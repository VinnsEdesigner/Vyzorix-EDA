// Integration test for the engine server: starts it, drives it over Connect.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';

const PORT = 7791;
const BASE = `http://127.0.0.1:${PORT}/vyzorix.engine.v1.EngineService`;
let proc;

async function rpc(method, body) {
  const res = await fetch(`${BASE}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : {} };
}

before(async () => {
  proc = spawn('node', ['server/engine/main.mjs', '--port', String(PORT)], {
    cwd: process.cwd(),
    stdio: 'ignore',
  });
  // Wait for the port to answer.
  for (let i = 0; i < 60; i++) {
    try {
      await fetch(`http://127.0.0.1:${PORT}/`, { method: 'POST', body: '{}' });
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  throw new Error('engine server did not start');
});

after(() => proc?.kill());

const BOARD = readFileSync('qa/data/pcbnew/component_classes_in.kicad_pcb', 'utf8');

test('opens a board and reports its shape', async () => {
  const r = await rpc('OpenDocument', {
    kind: 'DOCUMENT_KIND_PCB',
    fileName: 'component_classes_in.kicad_pcb',
    text: BOARD,
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.summary.footprintCount, 15);
  assert.equal(r.body.summary.trackCount, 59);
  assert.ok(r.body.session);
});

test('round-trips an edit, undo and redo', async () => {
  const open = await rpc('OpenDocument', {
    kind: 'DOCUMENT_KIND_PCB',
    fileName: 'b.kicad_pcb',
    text: BOARD,
  });
  const session = open.body.session;

  const edit = await rpc('ApplyEdits', {
    session,
    label: 'Add track',
    baseVersion: 1,
    operations: [
      {
        addTrack: {
          start: { x: '100000000', y: '100000000' },
          end: { x: '110000000', y: '100000000' },
          width: '250000',
          layer: '0',
          net: '0',
        },
      },
    ],
  });
  assert.equal(edit.status, 200);
  assert.equal(String(edit.body.version), '2');
  assert.equal(edit.body.upserted.length, 1);

  const undo = await rpc('Undo', { session });
  assert.equal(undo.body.applied, true);

  const redo = await rpc('Redo', { session });
  assert.equal(redo.body.applied, true);

  const saved = await rpc('SaveDocument', { session });
  assert.ok(saved.body.text.includes('kicad_pcb'));
});

test('refuses a stale write with failed_precondition', async () => {
  const open = await rpc('OpenDocument', {
    kind: 'DOCUMENT_KIND_PCB',
    fileName: 'c.kicad_pcb',
    text: BOARD,
  });
  const r = await rpc('ApplyEdits', {
    session: open.body.session,
    label: 'stale',
    baseVersion: '99',
    operations: [],
  });
  assert.equal(r.status, 400);
  assert.equal(r.body.code, 'failed_precondition');
});

test('runs DRC and returns real diagnostics', async () => {
  const open = await rpc('OpenDocument', {
    kind: 'DOCUMENT_KIND_PCB',
    fileName: 'd.kicad_pcb',
    text: BOARD,
  });
  const started = await rpc('StartDrc', { session: open.body.session });
  assert.ok(started.body.job);

  let status;
  for (let i = 0; i < 120; i++) {
    status = await rpc('GetDrcStatus', { job: started.body.job });
    if (status.body.state !== 'JOB_STATE_RUNNING') break;
    await new Promise((r) => setTimeout(r, 500));
  }
  assert.equal(status.body.state, 'JOB_STATE_DONE');

  const result = await rpc('GetDrcResult', { job: started.body.job });
  assert.ok(result.body.diagnostics.length > 0, 'DRC should find violations on this board');
  assert.ok(result.body.diagnostics[0].message.length > 0);
});

test('says so plainly for a document kind it cannot serve', async () => {
  const r = await rpc('OpenDocument', {
    kind: 'DOCUMENT_KIND_UNSPECIFIED',
    fileName: 'x.unknown',
    text: '',
  });
  // Connect maps `unimplemented` to 501, which is exactly right: the server
  // understood the request and does not offer that document kind yet.
  assert.equal(r.status, 501);
  assert.match(r.body.message, /not implemented/i);
});

// ---------------------------------------------------------------------------
// What a designer needs from the engine, rather than what it had to be walked
// around: the net table, nets on the copper it is given, a width to route to,
// and the netlist comparison that DRC cannot make.
// ---------------------------------------------------------------------------

/** Two resistor pads 10 mm apart on one net, the smallest routable board. */
const TWO_PADS = `(kicad_pcb (version 20260206) (generator "pcbnew") (generator_version "10.0")
  (layers (0 "F.Cu" signal) (2 "B.Cu" signal) (25 "Edge.Cuts" user))
  (footprint "R1" (layer "F.Cu") (uuid "11111111-1111-4111-8111-111111111111") (at 10 10)
    (pad "1" smd rect (at 0 0) (size 1 1) (layers "F.Cu") (net "A")
      (uuid "22222222-2222-4222-8222-222222222222")))
  (footprint "R2" (layer "F.Cu") (uuid "33333333-3333-4333-8333-333333333333") (at 20 10)
    (pad "1" smd rect (at 0 0) (size 1 1) (layers "F.Cu") (net "A")
      (uuid "44444444-4444-4444-8444-444444444444")))
)`;

/** proto3 leaves a zero out of the JSON, so a count that is absent is a zero. */
const count = (v) => v ?? 0;

const BUCK = readFileSync('examples/buck-20v-to-9v-2a/buck-20v-to-9v-2a.kicad_pcb', 'utf8');
const BUCK_NETLIST = readFileSync('examples/buck-20v-to-9v-2a/buck-20v-to-9v-2a.net', 'utf8');

test('the skeleton names every net, with the code an edit needs', async () => {
  const open = await rpc('OpenDocument', {
    kind: 'DOCUMENT_KIND_PCB',
    fileName: 'b.kicad_pcb',
    text: BUCK,
  });
  const sk = await rpc('GetSkeleton', { session: open.body.session });
  assert.equal(sk.status, 200);

  // The board's nets carry the schematic's path-qualified names; GND is a
  // global power net, so it has no path.
  const byName = new Map(sk.body.nets.map((n) => [n.name, n]));
  for (const name of ['/VIN', '/VOUT', '/SW', '/FB', '/BOOT', '/ENA', 'GND']) {
    assert.ok(byName.has(name), `skeleton should list the ${name} net`);
    assert.ok(byName.get(name).code > 0, `${name} needs a code`);
  }
  // The pad count is what says "rail" rather than "signal": GND has twenty —
  // eleven parts' ground pins plus U1's exposed pad, which its footprint draws
  // as a pad and nine thermal pads.
  assert.equal(byName.get('GND').padCount, 20);
  assert.equal(byName.get('/BOOT').padCount, 2);
});

test('a track carries the net it was given, and a bad code is no net at all', async () => {
  const open = await rpc('OpenDocument', {
    kind: 'DOCUMENT_KIND_PCB',
    fileName: 'p.kicad_pcb',
    text: TWO_PADS,
  });
  const session = open.body.session;
  const sk = await rpc('GetSkeleton', { session });
  const netA = sk.body.nets.find((n) => n.name === 'A').code;

  const add = await rpc('ApplyEdits', {
    session,
    label: 'two tracks',
    operations: [
      {
        addTrack: {
          start: { x: '8000000', y: '8000000' },
          end: { x: '9000000', y: '8000000' },
          width: '250000',
          layer: 0,
          net: netA,
        },
      },
      // A code the board does not have: netless copper, never a phantom net.
      {
        addTrack: {
          start: { x: '8000000', y: '12000000' },
          end: { x: '9000000', y: '12000000' },
          width: '250000',
          layer: 0,
          net: 9999,
        },
      },
    ],
  });
  assert.equal(add.status, 200);

  // The pads carry `(net "A")` too, so count segments rather than the string.
  const segmentsOf = (text) =>
    text
      .split('(segment ')
      .slice(1)
      .map((chunk) => chunk.slice(0, chunk.indexOf('(uuid')));
  const segments = segmentsOf((await rpc('GetDocument', { session })).body.text);
  assert.equal(segments.filter((t) => t.includes('(net "A")')).length, 1, 'one track on A');
  assert.equal(
    segments.filter((t) => t.includes('(net "")')).length,
    1,
    'the unknown code is no net',
  );
});

test('route takes a width, and the copper it produces is that wide', async () => {
  const open = await rpc('OpenDocument', {
    kind: 'DOCUMENT_KIND_PCB',
    fileName: 'p.kicad_pcb',
    text: TWO_PADS,
  });
  const session = open.body.session;

  const r = await rpc('Route', {
    session,
    from: { x: '10000000', y: '10000000' },
    to: { x: '20000000', y: '10000000' },
    layer: 'F.Cu',
    width: '600000',
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.applied, 1, `route should arrive: ${JSON.stringify(r.body.errors)}`);

  const doc = await rpc('GetDocument', { session });
  const widths = doc.body.text
    .split('(segment ')
    .slice(1)
    .map((chunk) => /\(width ([\d.]+)\)/.exec(chunk)?.[1])
    .filter(Boolean);
  assert.ok(widths.length > 0, 'the route should leave tracks behind');
  assert.deepEqual([...new Set(widths)], ['0.6'], 'every segment is 0.6 mm');
});

test('the netlist check finds a pad on the wrong net, and the update fixes it', async () => {
  // The board as the example has it, with C3 pin 1 put back on GND: the exact
  // error a stale board carries, and one no design rule can see.
  const broken = BUCK.replace(
    /(\(pad "1" smd roundrect\s*\(at -0\.775 0\s*\)[\s\S]{0,200}?)\(net "\/?SW"\)/,
    '$1(net "GND")',
  );
  assert.ok(broken !== BUCK, 'the fixture should have been edited');

  const open = await rpc('OpenDocument', {
    kind: 'DOCUMENT_KIND_PCB',
    fileName: 'b.kicad_pcb',
    text: broken,
  });
  const session = open.body.session;

  const dry = await rpc('UpdateFromNetlist', { session, netlistText: BUCK_NETLIST, dryRun: true });
  assert.equal(dry.status, 200, JSON.stringify(dry.body));
  // The fixture's board says `SW` where the netlist says `/SW`, so the run also
  // renames; the pad that is *wrong* is C3 pin 1, and the report names it.
  assert.ok(count(dry.body.changedPads) >= 1, 'the dry run should find work to do');
  assert.ok(
    dry.body.lines.some((l) => /^Reconnect C3 pin 1 from GND to \/SW\.$/.test(l.message)),
    `the report should name the pad: ${JSON.stringify(dry.body.lines.slice(0, 6))}`,
  );

  // A dry run writes nothing: the pad is still wrong.
  const afterDry = await rpc('GetDocument', { session });
  assert.match(
    afterDry.body.text,
    /\(pad "1" smd roundrect\s*\(at -0\.775 0\s*\)[\s\S]{0,200}?\(net "\/?GND"\)/,
  );

  const applied = await rpc('UpdateFromNetlist', {
    session,
    netlistText: BUCK_NETLIST,
    dryRun: false,
  });
  assert.equal(applied.status, 200, JSON.stringify(applied.body));
  assert.ok(count(applied.body.changedPads) >= 1, 'the update should change the pad');

  const after = await rpc('GetDocument', { session });
  assert.match(
    after.body.text,
    /\(pad "1" smd roundrect\s*\(at -0\.775 0\s*\)[\s\S]{0,200}?\(net "\/?SW"\)/,
  );
  assert.doesNotMatch(
    after.body.text,
    /\(pad "1" smd roundrect\s*\(at -0\.775 0\s*\)[\s\S]{0,200}?\(net "\/?GND"\)/,
  );

  // And now the same check passes, which is the point of having it.
  const clean = await rpc('UpdateFromNetlist', {
    session,
    netlistText: BUCK_NETLIST,
    dryRun: true,
  });
  assert.equal(
    count(clean.body.changedPads),
    0,
    `nothing left to change: ${JSON.stringify(clean.body.lines)}`,
  );
});

test('a part the board lacks is reported missing, then added from its footprint file', async () => {
  const netlist = `(export (version "E")
  (components
    (comp (ref "R9") (value "1k") (footprint "Resistor_SMD:R_0603_1608Metric")))
  (nets
    (net (code "1") (name "/A") (node (ref "R9") (pin "1")))
    (net (code "2") (name "/B") (node (ref "R9") (pin "2")))))`;
  const footprint = readFileSync(
    'examples/buck-20v-to-9v-2a/footprints/R_R_0603_1608Metric.kicad_mod',
    'utf8',
  );

  const open = await rpc('OpenDocument', {
    kind: 'DOCUMENT_KIND_PCB',
    fileName: 'empty.kicad_pcb',
    text: `(kicad_pcb (version 20260206) (generator "pcbnew") (generator_version "10.0")
  (layers (0 "F.Cu" signal) (2 "B.Cu" signal) (25 "Edge.Cuts" user)))`,
  });
  const session = open.body.session;

  const missing = await rpc('UpdateFromNetlist', { session, netlistText: netlist, dryRun: false });
  assert.equal(missing.status, 200, JSON.stringify(missing.body));
  assert.equal(count(missing.body.addedFootprints), 0, 'no library, so nothing to add');
  assert.ok(count(missing.body.errors) > 0, 'and it says so');

  const added = await rpc('UpdateFromNetlist', {
    session,
    netlistText: netlist,
    dryRun: false,
    footprints: [{ ref: 'R9', text: footprint }],
  });
  assert.equal(added.status, 200, JSON.stringify(added.body));
  assert.equal(count(added.body.addedFootprints), 1);

  // A footprint's name is its library id; the reference is a field.
  const doc = await rpc('GetDocument', { session });
  assert.match(doc.body.text, /\(property "Reference" "R9"/);
  assert.match(doc.body.text, /\(net "\/A"\)/);
  assert.match(doc.body.text, /\(net "\/B"\)/);
});

/** Start a DRC job and wait for it: every design-rule test needs this. */
async function runDrc(session) {
  const started = await rpc('StartDrc', { session });
  for (let i = 0; i < 240; i++) {
    const status = await rpc('GetDrcStatus', { job: started.body.job });
    if (status.body.state !== 'JOB_STATE_RUNNING' && status.body.state !== 'JOB_STATE_QUEUED') {
      const result = await rpc('GetDrcResult', { job: started.body.job });
      return result.body.diagnostics ?? [];
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('DRC did not finish');
}

test('finds the pads on a net without reading the whole board', async () => {
  const open = await rpc('OpenDocument', {
    kind: 'DOCUMENT_KIND_PCB',
    fileName: 'b.kicad_pcb',
    text: BUCK,
  });
  const session = open.body.session;

  // The question this exists to answer: which pad of U1 is VIN, and which is EN?
  const vin = await rpc('QueryItems', { session, types: ['pads'], refs: ['U1'], nets: ['/VIN'] });
  assert.equal(vin.status, 200);
  assert.equal(vin.body.total, 1);
  assert.deepEqual(
    vin.body.items.map((i) => i.pad),
    ['7'],
  );
  for (const item of vin.body.items) {
    assert.equal(item.net, '/VIN');
    assert.equal(item.ref, 'U1');
    assert.equal(item.size, '1.55 x 0.6');
    assert.equal(Number(item.at.x), 36700000);
    assert.equal(Number(item.at.y), 21365000);
  }

  // Two filters narrow to one item, which is the "eyeballs" step this replaces.
  const en = await rpc('QueryItems', { session, types: ['pads'], refs: ['U1'], nets: ['/ENA'] });
  assert.deepEqual(
    en.body.items.map((i) => i.pad),
    ['5'],
  );

  // Net filters work on copper too, with no reference to name — and the count it
  // gives agrees with the file, which is the only way to know it read them all.
  const doc = await rpc('GetDocument', { session });
  const gndInFile = doc.body.text
    .split('(segment ')
    .slice(1)
    .map((chunk) => chunk.slice(0, chunk.indexOf('(uuid')))
    .filter((chunk) => chunk.includes('(net "GND")')).length;
  const gndTracks = await rpc('QueryItems', { session, types: ['tracks'], nets: ['GND'] });
  assert.equal(gndTracks.body.total, gndInFile);
  assert.ok(gndInFile > 0, 'the fixture should have ground tracks');
  for (const item of gndTracks.body.items) assert.equal(item.net, 'GND');

  // A limit truncates the list, never the count.
  const limited = await rpc('QueryItems', { session, types: ['pads'], limit: 3 });
  assert.equal(limited.body.items.length, 3);
  assert.ok(limited.body.total > 3);

  // An empty filter matches nothing when the type does not exist.
  const none = await rpc('QueryItems', { session, types: ['blobs'] });
  assert.equal(none.body.total ?? 0, 0);
});

test('reads the netclass and the DRC rule table the engine actually uses', async () => {
  const open = await rpc('OpenDocument', {
    kind: 'DOCUMENT_KIND_PCB',
    fileName: 'b.kicad_pcb',
    text: BUCK,
  });
  const settings = await rpc('GetSettings', { session: open.body.session });
  assert.equal(settings.status, 200);

  const defaultClass = settings.body.netclasses.find((n) => n.isDefault);
  assert.ok(defaultClass, 'there is always a default class');
  assert.equal(defaultClass.name, 'Default');
  assert.equal(defaultClass.clearance, '200000', 'KiCad default clearance is 0.2 mm');

  // Every non-error rule is listed with the code a diagnostic carries, so a
  // caller can wire "ignore that finding" to "that rule".
  const silk = settings.body.severities.find((s) => s.rule === 'silk_overlap');
  assert.ok(silk, 'silk_overlap should be a rule');
  assert.ok(silk.errorCode > 0);
  assert.ok(['error', 'warning', 'ignore'].includes(silk.severity));
});

test('a tighter clearance class makes DRC find what it could not see, and ignoring it silences', async () => {
  const open = await rpc('OpenDocument', {
    kind: 'DOCUMENT_KIND_PCB',
    fileName: 'b.kicad_pcb',
    text: BUCK,
  });
  const session = open.body.session;

  // The board as shipped is clean at 0.2 mm.
  assert.equal((await runDrc(session)).length, 0);

  // Ask for 3 mm and the same board is full of clearance findings: the number
  // DRC uses is the netclass, not a constant.
  const tighten = await rpc('UpdateSettings', {
    session,
    netclasses: [{ name: '', clearance: '3000000' }],
  });
  assert.equal(tighten.status, 200, JSON.stringify(tighten.body));
  assert.ok(Number(tighten.body.applied ?? 0) > 0, JSON.stringify(tighten.body));

  const strict = await runDrc(session);
  assert.ok(strict.length > 0, 'a 3 mm clearance should flag this board');
  const codes = new Set(strict.map((d) => d.errorCode));

  // One of those codes is a rule with a name; ignoring that rule silences it,
  // which is the other half of the same feature.
  const settings = await rpc('GetSettings', { session });
  const rule = settings.body.severities.find((s) => codes.has(s.errorCode));
  assert.ok(rule, 'every finding should map to a named rule');

  const silence = await rpc('UpdateSettings', {
    session,
    severities: [{ rule: rule.rule, severity: 'ignore' }],
  });
  assert.equal(silence.status, 200);
  const afterIgnore = await runDrc(session);
  assert.equal(
    afterIgnore.filter((d) => d.errorCode === rule.errorCode).length,
    0,
    `${rule.rule} was ignored but still reported`,
  );

  // Back to the real rules, and back to clean.
  await rpc('UpdateSettings', {
    session,
    netclasses: [{ name: '', clearance: '200000' }],
    severities: [{ rule: rule.rule, severity: 'error' }],
  });
  assert.equal((await runDrc(session)).length, 0);
});

test('writes the board as one SVG, one named group per layer', async () => {
  const open = await rpc('OpenDocument', {
    kind: 'DOCUMENT_KIND_PCB',
    fileName: 'b.kicad_pcb',
    text: BUCK,
  });
  const r = await rpc('Export', { session: open.body.session, svg: true });
  assert.equal(r.status, 200);

  const file = r.body.files.find((f) => f.name.endsWith('.svg'));
  assert.ok(file, `expected an svg: ${JSON.stringify(r.body.files.map((f) => f.name))}`);
  const svg = Buffer.from(file.bytes, 'base64').toString('utf8');

  assert.match(svg, /<svg /);
  for (const layer of ['F.Cu', 'B.Cu', 'F.Silkscreen', 'Edge.Cuts']) {
    assert.match(svg, new RegExp(`data-layer="${layer.replace('.', '\\.')}"`), `${layer} group`);
  }
  assert.match(svg, /<path /, 'the drawing is vector, not a raster');

  // Each layer in its own colour is what makes it a picture rather than a
  // stack of identical stencils.
  const colours = new Set(
    [...svg.matchAll(/stroke:(#[0-9a-fA-F]{6})/g)].map((m) => m[1].toLowerCase()),
  );
  assert.ok(colours.size > 1, `expected several layer colours, got ${[...colours].join(', ')}`);
});

test('one violation can be excluded without demoting its whole rule', async () => {
  const open = await rpc('OpenDocument', {
    kind: 'DOCUMENT_KIND_PCB',
    fileName: 'b.kicad_pcb',
    text: BUCK,
  });
  const session = open.body.session;

  // Make the board produce findings, then take the first one's key.
  await rpc('UpdateSettings', { session, netclasses: [{ name: '', clearance: '3000000' }] });
  const strict = await runDrc(session);
  assert.ok(strict.length > 1, 'the fixture needs more than one finding for this test');
  const target = strict[0];
  assert.ok(target.exclusionKey, 'a diagnostic must carry the key that silences it');
  assert.ok(target.exclusionKey.includes('|'), 'the key is |-separated, as KiCad writes it');

  const excluded = await rpc('UpdateSettings', { session, exclude: [target.exclusionKey] });
  assert.equal(excluded.status, 200, JSON.stringify(excluded.body));
  assert.ok((excluded.body.settings.exclusions ?? []).includes(target.exclusionKey));

  const after = await runDrc(session);
  const same = after.filter(
    (d) =>
      d.errorCode === target.errorCode &&
      Number(d.position.x) === Number(target.position.x) &&
      Number(d.position.y) === Number(target.position.y),
  );
  // The excluded one is still reported — as an exclusion, which is how KiCad
  // shows what you suppressed — and the confirmation came from the list.
  assert.ok(
    same.some((d) => d.severity === 'exclusion'),
    `the excluded finding should be reported as an exclusion: ${JSON.stringify(same.map((d) => d.severity))}`,
  );
  assert.equal(
    after.filter((d) => d.severity === 'error').length,
    strict.length - 1,
    'exactly one finding stopped being an error',
  );

  // And back: the same key taken out of the list makes it an error again.
  const included = await rpc('UpdateSettings', { session, include: [target.exclusionKey] });
  assert.equal(included.status, 200);
  assert.ok(!(included.body.settings.exclusions ?? []).includes(target.exclusionKey));
  const back = await runDrc(session);
  assert.equal(back.filter((d) => d.severity === 'exclusion').length, 0);
});

test('rules and exclusions survive a save, because the project text carries them', async () => {
  const open = await rpc('OpenDocument', {
    kind: 'DOCUMENT_KIND_PCB',
    fileName: 'b.kicad_pcb',
    text: BUCK,
  });
  const session = open.body.session;

  // A tightened default class, a demoted rule, a named class with a net in it,
  // and one excluded violation.
  await rpc('UpdateSettings', { session, netclasses: [{ name: '', clearance: '3000000' }] });
  const strict = await runDrc(session);
  const key = strict[0].exclusionKey;

  const edited = await rpc('UpdateSettings', {
    session,
    netclasses: [
      { name: '', clearance: '3000000' },
      { name: 'Power', trackWidth: '600000', clearance: '300000', nets: ['/SW'] },
    ],
    severities: [{ rule: 'silk_overlap', severity: 'ignore' }],
    exclude: [key],
    minClearance: '150000',
  });
  assert.equal(edited.status, 200, JSON.stringify(edited.body));

  const saved = await rpc('SaveDocument', { session });
  assert.ok(saved.body.projectText, 'a board save must hand back the project too');
  const project = JSON.parse(saved.body.projectText);
  assert.ok(Array.isArray(project.net_settings.classes), 'netclasses are in the project');
  assert.deepEqual(
    project.net_settings.netclass_assignments['/SW'],
    ['Power'],
    'assignments are a list per net, which is how the schema reads them',
  );
  assert.equal(project.board.design_settings.rule_severities.silk_overlap, 'ignore');
  assert.equal(project.board.design_settings.rules.min_clearance, 0.15);
  assert.ok(
    project.board.design_settings.drc_exclusions.some(([k]) => k === key),
    'the exclusion is in the project',
  );

  // Reopen with that project: the rules are the ones that were saved, and a
  // class's own extra fields (colours, tuning) would have survived a save of a
  // project that had them — this one did not, so the shape is all that matters.
  const reopened = await rpc('OpenDocument', {
    kind: 'DOCUMENT_KIND_PCB',
    fileName: 'b.kicad_pcb',
    text: saved.body.text,
    projectText: saved.body.projectText,
  });
  const settings = await rpc('GetSettings', { session: reopened.body.session });
  const byName = new Map(settings.body.netclasses.map((n) => [n.name, n]));
  assert.equal(byName.get('Default').clearance, '3000000');
  assert.equal(byName.get('Power').trackWidth, '600000');
  assert.deepEqual(byName.get('Power').nets, ['/SW']);
  assert.equal(settings.body.minClearance, '150000');
  assert.equal(settings.body.severities.find((s) => s.rule === 'silk_overlap').severity, 'ignore');
  assert.ok(settings.body.exclusions.includes(key));

  // And the reopened board still has the same rules in force: DRC at 3 mm.
  const again = await runDrc(reopened.body.session);
  assert.ok(again.length > 0, 'the saved clearance must still be the one checked');
  assert.ok(
    again.some((d) => d.severity === 'exclusion' || d.exclusionKey === key),
    'and the saved exclusion is still known',
  );
});

// ---------------------------------------------------------------------------
// The jobset runner: a real board, a real jobset, the files it produces.
// ---------------------------------------------------------------------------

/** A jobset KiCad would write: a position job into a folder, and an archive. */
const JOBSET_TEXT = `{
  "meta": { "filename": "fab.kicad_jobset", "version": 1 },
  "jobs": [
    { "id": "pos-1", "type": "pcb_export_pos", "description": "",
      "settings": { "side": "both", "format": 2, "units": "mm" } },
    { "id": "drc-1", "type": "pcb_drc", "description": "",
      "settings": { "units": "mm" } }
  ],
  "outputs": [
    { "id": "to-folder", "type": "folder", "only": [], "description": "",
      "output_path": "/tmp/fab" },
    { "id": "to-zip", "type": "archive", "only": ["pos-1"], "description": "Zip",
      "output_path": "/tmp/fab/pos.zip" }
  ]
}`;

test('runs the job types it has, and names the ones it does not', async () => {
  const open = await rpc('OpenDocument', {
    kind: 'DOCUMENT_KIND_PCB',
    fileName: 'b.kicad_pcb',
    text: BUCK,
  });
  const r = await rpc('RunJobset', {
    session: open.body.session,
    text: JOBSET_TEXT,
    fileName: 'fab.kicad_jobset',
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));

  const [folder, archive] = r.body.destinations;
  assert.equal(r.body.problems, undefined, 'a well-formed jobset has no problems');

  // The position job ran, into the folder, and produced a file per side.
  const posJob = folder.jobs.find((j) => j.type === 'pcb_export_pos');
  assert.ok(posJob.ok, JSON.stringify(posJob.messages));
  const posFiles = folder.files.filter((f) => f.name.endsWith('.pos'));
  assert.equal(
    posFiles.length,
    2,
    `expected both sides: ${JSON.stringify(folder.files.map((f) => f.name))}`,
  );
  assert.match(posFiles[0].name, /^\/tmp\/fab\/.*\.pos$/);
  assert.ok(Buffer.from(posFiles[0].bytes, 'base64').length > 0);

  // A type nobody has ported is named, and the destination is not a success
  // because of it — but the position file it did not stop is there.
  const unported = folder.jobs.find((j) => j.type === 'pcb_drc');
  assert.ok(!unported.ok, 'an unported type is not a success');
  assert.match(unported.messages.join(' '), /no job of type "pcb_drc" is ported yet/);
  assert.ok(!folder.ok, 'one failed job fails the destination');

  // The archive destination selected only the position job, and zipped it.
  assert.equal(archive.jobs.length, 1);
  assert.equal(archive.jobs[0].type, 'pcb_export_pos');
  assert.equal(archive.files.length, 1);
  assert.equal(archive.files[0].name, '/tmp/fab/pos.zip');
  const zip = Buffer.from(archive.files[0].bytes, 'base64');
  assert.equal(zip.subarray(0, 4).toString('hex'), '504b0304', 'a local file header');
  assert.ok(archive.ok, JSON.stringify(archive.errors));
});

test('a dry run walks the same jobs and writes nothing', async () => {
  const open = await rpc('OpenDocument', {
    kind: 'DOCUMENT_KIND_PCB',
    fileName: 'b.kicad_pcb',
    text: BUCK,
  });
  const r = await rpc('RunJobset', { session: open.body.session, text: JOBSET_TEXT, dryRun: true });
  assert.equal(r.status, 200);

  const [folder] = r.body.destinations;
  assert.deepEqual(folder.files, undefined, 'a dry run produces no files');
  assert.equal(folder.jobs.find((j) => j.type === 'pcb_export_pos').messages[0], 'dry run: not run');
});

test('reports a jobset it cannot read, and still runs the destinations it can', async () => {
  const open = await rpc('OpenDocument', {
    kind: 'DOCUMENT_KIND_PCB',
    fileName: 'b.kicad_pcb',
    text: BUCK,
  });
  const broken = JSON.parse(JOBSET_TEXT);
  broken.jobs[1] = { id: 'x' }; // no type

  const r = await rpc('RunJobset', { session: open.body.session, text: JSON.stringify(broken) });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.problems, [{ path: 'jobs[1].type', message: 'a job needs a type' }]);
  // The surviving job still ran.
  assert.ok(r.body.destinations[0].files.some((f) => f.name.endsWith('.pos')));
});

test('a destination that is not named is not run', async () => {
  const open = await rpc('OpenDocument', {
    kind: 'DOCUMENT_KIND_PCB',
    fileName: 'b.kicad_pcb',
    text: BUCK,
  });
  const r = await rpc('RunJobset', {
    session: open.body.session,
    text: JOBSET_TEXT,
    only: ['to-zip'],
  });
  assert.equal(r.body.destinations.length, 1);
  assert.equal(r.body.destinations[0].id, 'to-zip');
});

test('a real fabrication jobset runs gerbers, drill and position in one go', async () => {
  const open = await rpc('OpenDocument', {
    kind: 'DOCUMENT_KIND_PCB',
    fileName: 'b.kicad_pcb',
    text: BUCK,
  });
  const jobset = `{
    "meta": { "filename": "fab.kicad_jobset", "version": 1 },
    "jobs": [
      { "id": "g", "type": "pcb_export_gerbers", "description": "",
        "settings": { "layers": ["F.Cu", "B.Cu", "Edge.Cuts"], "create_gerber_job_file": true } },
      { "id": "d", "type": "pcb_export_drill", "description": "",
        "settings": { "format": "excellon", "units": "mm", "generate_map": false } },
      { "id": "p", "type": "pcb_export_pos", "description": "", "settings": { "side": "both" } }
    ],
    "outputs": [
      { "id": "fab", "type": "folder", "only": [], "description": "", "output_path": "/tmp/fab" }
    ]
  }`;

  const r = await rpc('RunJobset', { session: open.body.session, text: jobset });
  assert.equal(r.status, 200, JSON.stringify(r.body));

  const [destination] = r.body.destinations;
  const names = (destination.files ?? []).map((f) => f.name);
  const has = (suffix) => names.some((n) => n.endsWith(suffix));

  // The Gerber job honoured `layers`: three copper/outline files and the job
  // file, and no silkscreen or mask, which the job did not ask for.
  assert.ok(has('-F_Cu.gbr'), names.join(', '));
  assert.ok(has('-B_Cu.gbr'));
  assert.ok(has('-Edge_Cuts.gbr'));
  assert.ok(has('-job.gbrjob'));
  assert.ok(!has('-F_Silkscreen.gbr'), 'a layer the job did not name is not plotted');
  assert.ok(!has('-F_Mask.gbr'));

  // The drill job honoured `generate_map: false`: the .drl files, no maps.
  assert.ok(has('-PTH.drl'));
  assert.ok(has('-NPTH.drl'));
  assert.ok(!names.some((n) => n.includes('drl_map')), 'generate_map false means no maps');

  // And the position job, as before.
  assert.equal(names.filter((n) => n.endsWith('.pos')).length, 2);

  // Every job succeeded, so the destination did.
  assert.ok(destination.ok, JSON.stringify(destination.jobs));
  for (const job of destination.jobs) assert.ok(job.ok, `${job.type}: ${job.messages}`);
  // Settings this engine cannot apply are named, not swallowed.
  const drillJob = destination.jobs.find((j) => j.type === 'pcb_export_drill');
  assert.ok(drillJob.messages.some((m) => m.includes('generate_map')));
});

test('the svg job plots the layers it names, and can write one file per layer', async () => {
  const open = await rpc('OpenDocument', {
    kind: 'DOCUMENT_KIND_PCB',
    fileName: 'b.kicad_pcb',
    text: BUCK,
  });
  const jobset = (settings) => `{
    "meta": { "version": 1 },
    "jobs": [ { "id": "s", "type": "pcb_export_svg", "description": "", "settings": ${JSON.stringify(settings)} } ],
    "outputs": [ { "id": "o", "type": "folder", "only": [], "output_path": "/tmp/svg" } ]
  }`;

  // One document, cropped to the board, only the layers the job asked for.
  const single = await rpc('RunJobset', {
    session: open.body.session,
    text: jobset({ layers: ['F.Cu', 'Edge.Cuts'], fit_page_to_board: true, gen_mode: 'single' }),
  });
  const singleFile = single.body.destinations[0].files[0];
  assert.equal(singleFile.name, '/tmp/svg/b.svg');
  const svg = Buffer.from(singleFile.bytes, 'base64').toString('utf8');
  assert.match(svg, /data-layer="F\.Cu"/);
  assert.match(svg, /data-layer="Edge\.Cuts"/);
  assert.ok(!/data-layer="B\.Cu"/.test(svg), 'a layer the job did not name is not plotted');

  // `gen_mode: multi` is one document per layer, as kicad-cli writes.
  const multi = await rpc('RunJobset', {
    session: open.body.session,
    text: jobset({ layers: ['F.Cu', 'B.Cu'], gen_mode: 'multi' }),
  });
  const names = multi.body.destinations[0].files.map((f) => f.name).sort();
  assert.deepEqual(names, ['/tmp/svg/b-B_Cu.svg', '/tmp/svg/b-F_Cu.svg']);
});

test('the stats job writes the board statistics report', async () => {
  const open = await rpc('OpenDocument', {
    kind: 'DOCUMENT_KIND_PCB',
    fileName: 'buck.kicad_pcb',
    text: BUCK,
  });
  const jobset = (settings) => `{
    "meta": { "version": 1 },
    "jobs": [ { "id": "st", "type": "pcb_export_stats", "description": "", "settings": ${JSON.stringify(settings)} } ],
    "outputs": [ { "id": "o", "type": "folder", "only": [], "output_path": "/tmp/stats" } ]
  }`;

  const report = await rpc('RunJobset', {
    session: open.body.session,
    text: jobset({ output_format: 'report', units: 'mm' }),
  });
  const file = report.body.destinations[0].files[0];
  // The default name carries `_statistics`, so a run cannot overwrite the
  // ERC/DRC report or a JSON export beside it.
  assert.equal(file.name, '/tmp/stats/buck_statistics.rpt');
  const text = Buffer.from(file.bytes, 'base64').toString('utf8');
  assert.match(text, /PCB statistics report/);
  // The buck board's own parts, as the report counts them.
  assert.match(text, /13/, 'the footprint count is in the report');

  const json = await rpc('RunJobset', {
    session: open.body.session,
    text: jobset({ output_format: 'json', units: 'in' }),
  });
  const jsonFile = json.body.destinations[0].files[0];
  assert.equal(jsonFile.name, '/tmp/stats/buck_statistics.json');
  const parsed = JSON.parse(Buffer.from(jsonFile.bytes, 'base64').toString('utf8'));
  assert.ok(Object.keys(parsed).length > 0, 'the JSON report has sections');
});

test('every board job type the engine ports produces its file, or says why not', async () => {
  const open = await rpc('OpenDocument', {
    kind: 'DOCUMENT_KIND_PCB',
    fileName: 'buck.kicad_pcb',
    text: BUCK,
  });

  // One jobset with every type, so one run answers for all of them.
  const settings = (type) => ({
    ...(type === '3d' ? { format: 'vrml' } : {}),
    ...(type === 'pdf' || type === 'ps' || type === 'dxf' || type === 'hpgl' || type === 'svg'
      ? { layers: ['F.Cu', 'Edge.Cuts'] }
      : {}),
  });
  const types = ['pdf', 'ps', 'dxf', 'hpgl', 'gencad', 'ipcd356', 'ipc2581', 'odb', '3d'];
  const jobset = JSON.stringify({
    meta: { version: 1 },
    jobs: types.map((type) => ({
      id: type,
      type: `pcb_export_${type}`,
      description: '',
      settings: settings(type),
    })),
    outputs: [{ id: 'o', type: 'folder', only: [], output_path: '/tmp/all' }],
  });

  const r = await rpc('RunJobset', { session: open.body.session, text: jobset });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const destination = r.body.destinations[0];
  // Keyed by the job's own type, so the assertions below name the job, not the file.
  const byType = new Map(
    destination.jobs.map((j) => [j.type.replace(/^pcb_export_/, ''), j]),
  );
  const names = (destination.files ?? []).map((f) => f.name);
  const produced = (suffix) => names.some((n) => n.endsWith(suffix));

  // The four plot formats the plotter still supports, one file per layer.
  assert.ok(produced('-F_Cu.pdf'), names.join(', '));
  assert.ok(produced('-F_Cu.ps'));
  assert.ok(produced('-F_Cu.dxf'));

  // HPGL is the one the plotter itself refuses, and the message says so in
  // KiCad's own words rather than "no files".
  const hpgl = byType.get('hpgl');
  assert.ok(!hpgl.ok);
  assert.match(hpgl.messages.join(' '), /HPGL plotting is no longer supported as of KiCad 10\.0/);

  // The netlist-style exports and the 3D model.
  assert.ok(produced('.cad'), 'GenCAD');
  assert.ok(produced('.d356'), 'IPC-D-356');
  assert.ok(produced('.xml'), 'IPC-2581');
  assert.ok(produced('.wrl'), 'VRML');

  // ODB++ is the one whose writer has no headless entry point yet, and it says
  // which dialog owns it.
  const odb = byType.get('odb');
  assert.ok(!odb.ok);
  assert.match(odb.messages.join(' '), /dialog_export_odbpp/);

  // Everything else succeeded.
  for (const type of ['pdf', 'ps', 'dxf', 'gencad', 'ipcd356', 'ipc2581', '3d']) {
    assert.ok(byType.get(type).ok, `${type}: ${byType.get(type).messages}`);
  }
});

// ---------------------------------------------------------------------------
// The schematic half of the jobset runner: a schematic session, its jobs, and
// a job that needs the other document.
// ---------------------------------------------------------------------------

const SCHEMATIC = readFileSync('examples/buck-20v-to-9v-2a/buck-20v-to-9v-2a.kicad_sch', 'utf8');

async function openSchematic() {
  const r = await rpc('OpenDocument', {
    kind: 'DOCUMENT_KIND_SCHEMATIC',
    fileName: 'buck.kicad_sch',
    text: SCHEMATIC,
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.session;
}

test('a schematic jobset runs BOM, netlist, SVG and ERC against a schematic', async () => {
  const session = await openSchematic();

  const jobset = JSON.stringify({
    meta: { version: 1 },
    jobs: [
      {
        id: 'bom',
        type: 'sch_export_bom',
        description: '',
        settings: {
          output_filename: 'bom_base.txt',
          field_delimiter: ',',
          fields_ordered: ['Reference', 'Value', 'Footprint', '${QUANTITY}'],
          fields_labels: ['Refs', 'Value', 'Footprint', 'Qty'],
          sort_field: 'Reference',
        },
      },
      { id: 'net', type: 'sch_export_netlist', description: '', settings: { format: 'kicad' } },
      // A jobset always carries `format`; the file's value wins over the
      // subclass's default, which is upstream's rule.
      { id: 'svg', type: 'sch_export_plot_svg', description: '', settings: { format: 'svg', plot_all: true } },
      {
        id: 'erc',
        type: 'sch_erc',
        description: '',
        settings: { format: 'report', fail_on_error: false },
      },
    ],
    outputs: [{ id: 'o', type: 'folder', only: [], output_path: '/tmp/sch' }],
  });

  const r = await rpc('RunJobset', { session, text: jobset });
  assert.equal(r.status, 200, JSON.stringify(r.body));

  const [destination] = r.body.destinations;
  const byType = new Map(destination.jobs.map((j) => [j.type, j]));
  const names = destination.files.map((f) => f.name);
  const text = (name) =>
    Buffer.from(destination.files.find((f) => f.name === name).bytes, 'base64').toString('utf8');

  // The BOM honoured the job's own output name and its columns.
  assert.ok(names.includes('/tmp/sch/bom_base.txt'), names.join(', '));
  const bom = text('/tmp/sch/bom_base.txt');
  assert.match(bom.split('\n')[0], /^Refs,Value,Footprint,Qty/);
  assert.match(bom, /\bR\d+\b/, 'the buck board has resistors');

  // The netlist is the KiCad s-expression document.
  assert.ok(names.includes('/tmp/sch/buck.net'), names.join(', '));
  assert.match(text('/tmp/sch/buck.net'), /\(export\s+\(version/);

  // The SVG plot wrote the sheet.
  assert.ok(names.some((n) => n.endsWith('.svg')), names.join(', '));

  // The ERC report is the text report.
  assert.ok(names.includes('/tmp/sch/buck-erc.rpt'), names.join(', '));
  assert.match(text('/tmp/sch/buck-erc.rpt'), /ERC report/);

  for (const job of destination.jobs) assert.ok(job.ok, `${job.type}: ${job.messages}`);
  assert.ok(destination.ok, JSON.stringify(destination.jobs));
  // The reported type is the jobset's registry name; the dispatcher ran it as
  // the `plot` job it builds.
  assert.ok(byType.has('sch_export_plot_svg'), [...byType.keys()].join(', '));
});

test('a schematic plot job writes PDF, DXF and PostScript', async () => {
  const session = await openSchematic();

  const jobset = JSON.stringify({
    meta: { version: 1 },
    jobs: [
      { id: 'pdf', type: 'sch_export_plot_pdf', description: '', settings: { format: 'pdf' } },
      { id: 'dxf', type: 'sch_export_plot_dxf', description: '', settings: { format: 'dxf' } },
      { id: 'ps', type: 'sch_export_plot_ps', description: '', settings: { format: 'post' } },
    ],
    outputs: [{ id: 'o', type: 'folder', only: [], output_path: '/tmp/schplot' }],
  });

  const r = await rpc('RunJobset', { session, text: jobset });
  assert.equal(r.status, 200, JSON.stringify(r.body));

  const [destination] = r.body.destinations;
  const names = destination.files.map((f) => f.name);

  assert.ok(names.includes('/tmp/schplot/buck.pdf'), names.join(', '));
  assert.ok(names.some((n) => n.endsWith('.dxf')), names.join(', '));
  assert.ok(names.some((n) => n.endsWith('.ps')), names.join(', '));

  const pdf = Buffer.from(
    destination.files.find((f) => f.name === '/tmp/schplot/buck.pdf').bytes,
    'base64',
  );
  assert.equal(pdf.subarray(0, 5).toString('latin1'), '%PDF-');

  for (const job of destination.jobs) assert.ok(job.ok, `${job.type}: ${job.messages}`);
});

test('a job that needs the other document is named, not run', async () => {
  const schematic = await openSchematic();
  const board = await rpc('OpenDocument', {
    kind: 'DOCUMENT_KIND_PCB',
    fileName: 'b.kicad_pcb',
    text: BUCK,
  });

  // A board job against a schematic session.
  const onSchematic = await rpc('RunJobset', {
    session: schematic,
    text: JSON.stringify({
      meta: { version: 1 },
      jobs: [{ id: 'p', type: 'pcb_export_pos', description: '', settings: {} }],
      outputs: [{ id: 'o', type: 'folder', only: [], output_path: '/tmp/x' }],
    }),
  });
  assert.equal(onSchematic.status, 200);
  const boardJob = onSchematic.body.destinations[0].jobs[0];
  assert.ok(!boardJob.ok);
  assert.match(boardJob.messages.join(' '), /needs a board document; this run is against a schematic/);

  // A schematic job against a board session.
  const onBoard = await rpc('RunJobset', {
    session: board.body.session,
    text: JSON.stringify({
      meta: { version: 1 },
      jobs: [{ id: 'b', type: 'sch_export_bom', description: '', settings: {} }],
      outputs: [{ id: 'o', type: 'folder', only: [], output_path: '/tmp/x' }],
    }),
  });
  assert.equal(onBoard.status, 200);
  const schJob = onBoard.body.destinations[0].jobs[0];
  assert.ok(!schJob.ok);
  assert.match(schJob.messages.join(' '), /needs a schematic document; this run is against a board/);
});

test('ERC honours fail_on_error but still writes its report', async () => {
  const session = await openSchematic();

  const jobset = (fail) =>
    JSON.stringify({
      meta: { version: 1 },
      jobs: [
        {
          id: 'erc',
          type: 'sch_erc',
          description: '',
          settings: { format: 'json', fail_on_error: fail },
        },
      ],
      outputs: [{ id: 'o', type: 'folder', only: [], output_path: '/tmp/erc' }],
    });

  // The buck schematic has ERC violations, so `fail_on_error: true` fails the job
  // — but the report is written either way.
  const strict = await rpc('RunJobset', { session, text: jobset(true) });
  const strictDestination = strict.body.destinations[0];
  assert.notEqual(strictDestination.jobs[0].ok, true, 'violations fail the job');
  const strictFile = strictDestination.files.find((f) => f.name.endsWith('.json'));
  assert.ok(strictFile, 'the report is written even when the job fails');
  const report = JSON.parse(Buffer.from(strictFile.bytes, 'base64').toString('utf8'));
  assert.match(report.$schema, /erc\.v1\.json/);
  assert.ok(report.sheets.some((s) => s.violations.length > 0), 'the report names violations');

  // `fail_on_error: false` reports the same violations as a success.
  const lenient = await rpc('RunJobset', { session, text: jobset(false) });
  assert.equal(lenient.body.destinations[0].jobs[0].ok, true);
});

// ---------------------------------------------------------------------------
// The kicad-cli command jobs: a footprint document, and the commands that run
// on it (and the ones this build cannot).
// ---------------------------------------------------------------------------

const FOOTPRINT = readFileSync(
  'examples/buck-20v-to-9v-2a/footprints/R_R_0603_1608Metric.kicad_mod',
  'utf8',
);

async function openFootprint() {
  const r = await rpc('OpenDocument', {
    kind: 'DOCUMENT_KIND_FOOTPRINT',
    fileName: 'R_0603_1608Metric.kicad_mod',
    text: FOOTPRINT,
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
}

test('opens a footprint and runs fp_export_svg and fp_upgrade on it', async () => {
  const open = await openFootprint();
  assert.equal(open.summary.footprintCount, 1);
  const session = open.session;

  const svg = await rpc('RunJob', {
    session,
    type: 'fp_export_svg',
    settingsJson: JSON.stringify({ format: 'svg' }),
  });
  assert.equal(svg.status, 200, JSON.stringify(svg.body));
  assert.ok(svg.body.ok, JSON.stringify(svg.body.messages));
  assert.equal(svg.body.files[0].name, 'R_0603_1608Metric.svg');
  const text = Buffer.from(svg.body.files[0].bytes, 'base64').toString('utf8');
  assert.match(text, /<svg/);
  assert.ok(text.length > 2000, `expected real geometry, got ${text.length} bytes`);
  assert.match(text, /<(path|rect|polygon|circle)/, 'the footprint is drawn');

  const up = await rpc('RunJob', { session, type: 'fp_upgrade', settingsJson: '{}' });
  assert.equal(up.status, 200);
  assert.ok(up.body.ok);
  assert.equal(up.body.files[0].name, 'R_0603_1608Metric.kicad_mod');
  assert.match(
    Buffer.from(up.body.files[0].bytes, 'base64').toString('utf8'),
    /^\(footprint "R_0603_1608Metric"/,
  );
});

test('a footprint session refuses a job that needs another document', async () => {
  const open = await openFootprint();

  const pos = await rpc('RunJob', { session: open.session, type: 'pcb_export_pos', settingsJson: '{}' });
  assert.notEqual(pos.body.ok, true);
  assert.match(pos.body.messages.join(' '), /needs a board document; this run is against a footprint/);

  const sym = await rpc('RunJob', {
    session: open.session,
    type: 'sym_export_svg',
    settingsJson: '{}',
  });
  assert.notEqual(sym.body.ok, true);
  assert.match(sym.body.messages.join(' '), /needs a symbol document/);
});

test('the schematic upgrade writes the current format, and pythonbom writes the XML BOM', async () => {
  const open = await rpc('OpenDocument', {
    kind: 'DOCUMENT_KIND_SCHEMATIC',
    fileName: 'buck.kicad_sch',
    text: SCHEMATIC,
  });
  const session = open.body.session;

  const up = await rpc('RunJob', { session, type: 'upgrade', settingsJson: '{}' });
  assert.equal(up.status, 200);
  assert.ok(up.body.ok, JSON.stringify(up.body.messages));
  assert.equal(up.body.files[0].name, 'buck.kicad_sch');
  assert.match(Buffer.from(up.body.files[0].bytes, 'base64').toString('utf8'), /^\(kicad_sch/);

  // `pythonbom` writes the XML bill of materials; it never ran Python.
  const py = await rpc('RunJob', { session, type: 'pythonbom', settingsJson: '{}' });
  assert.ok(py.body.ok, JSON.stringify(py.body.messages));
  assert.equal(py.body.files[0].name, 'buck-bom.xml');
  assert.match(Buffer.from(py.body.files[0].bytes, 'base64').toString('utf8'), /<components/);
});

test('a jobset cannot hold a kicad-cli command', async () => {
  const open = await openFootprint();
  const jobset = JSON.stringify({
    meta: { version: 1 },
    jobs: [{ id: 'f', type: 'fp_export_svg', description: '', settings: {} }],
    outputs: [{ id: 'o', type: 'folder', only: [], output_path: '/tmp/fp' }],
  });

  const r = await rpc('RunJobset', { session: open.session, text: jobset });
  assert.equal(r.status, 200);
  const job = r.body.destinations[0].jobs[0];
  assert.notEqual(job.ok, true);
  assert.match(job.messages.join(' '), /kicad-cli command, not a jobset job/);
});

// ---------------------------------------------------------------------------
// The symbol library: sym_export_svg, sym_upgrade, and the pythonbom XML.
// ---------------------------------------------------------------------------

const SYMBOL_LIB = readFileSync('designer/public/symbols/Comparator.kicad_sym', 'utf8');

async function openSymbolLib() {
  const r = await rpc('OpenDocument', {
    kind: 'DOCUMENT_KIND_SYMBOL',
    fileName: 'Comparator.kicad_sym',
    text: SYMBOL_LIB,
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
}

test('opens a symbol library and exports one symbol as SVG, unit by unit', async () => {
  const open = await openSymbolLib();
  assert.ok(open.summary.symbolCount > 10, `expected a library, got ${open.summary.symbolCount}`);

  const svg = await rpc('RunJob', {
    session: open.session,
    type: 'sym_export_svg',
    settingsJson: JSON.stringify({ symbol: 'LM339' }),
  });
  assert.equal(svg.status, 200, JSON.stringify(svg.body));
  assert.ok(svg.body.ok, JSON.stringify(svg.body.messages));

  // LM339 is a quad comparator: four units plus the power unit.
  assert.deepEqual(
    svg.body.files.map((f) => f.name).sort(),
    [
      'LM339_unit1.svg',
      'LM339_unit2.svg',
      'LM339_unit3.svg',
      'LM339_unit4.svg',
      'LM339_unit5.svg',
    ],
  );

  const text = Buffer.from(svg.body.files[0].bytes, 'base64').toString('utf8');
  assert.match(text, /<svg/);
  assert.ok(text.length > 500, `expected real geometry, got ${text.length} bytes`);

  const missing = await rpc('RunJob', {
    session: open.session,
    type: 'sym_export_svg',
    settingsJson: JSON.stringify({ symbol: 'NOPE' }),
  });
  assert.notEqual(missing.body.ok, true);
  assert.match(missing.body.messages.join(' '), /there is no symbol "NOPE"/);
});

test('upgrades a symbol library, and pythonbom writes the XML bill of materials', async () => {
  const open = await openSymbolLib();
  const up = await rpc('RunJob', { session: open.session, type: 'sym_upgrade', settingsJson: '{}' });
  assert.equal(up.status, 200);
  assert.ok(up.body.ok, JSON.stringify(up.body.messages));
  assert.equal(up.body.files[0].name, 'Comparator.kicad_sym');
  assert.match(
    Buffer.from(up.body.files[0].bytes, 'base64').toString('utf8'),
    /^\(kicad_symbol_lib/,
  );

  const sch = await rpc('OpenDocument', {
    kind: 'DOCUMENT_KIND_SCHEMATIC',
    fileName: 'buck.kicad_sch',
    text: SCHEMATIC,
  });
  const bom = await rpc('RunJob', { session: sch.body.session, type: 'pythonbom', settingsJson: '{}' });
  assert.ok(bom.body.ok, JSON.stringify(bom.body.messages));
  assert.equal(bom.body.files[0].name, 'buck-bom.xml');

  const xml = Buffer.from(bom.body.files[0].bytes, 'base64').toString('utf8');
  assert.match(xml, /<export/);
  assert.match(xml, /<components/);
});

test('a symbol session refuses a job that needs another document', async () => {
  const open = await openSymbolLib();
  const pos = await rpc('RunJob', {
    session: open.session,
    type: 'pcb_export_pos',
    settingsJson: '{}',
  });
  assert.notEqual(pos.body.ok, true);
  assert.match(pos.body.messages.join(' '), /needs a board document; this run is against a symbol/);
});

test('a mixed board+schematic jobset runs each job against its own document', async () => {
  // The session is the schematic; the board travels as the second document.
  const open = await rpc('OpenDocument', {
    kind: 'DOCUMENT_KIND_SCHEMATIC',
    fileName: 'buck.kicad_sch',
    text: SCHEMATIC,
  });
  assert.equal(open.status, 200, JSON.stringify(open.body));

  const jobset = JSON.stringify({
    meta: { version: 1 },
    jobs: [
      { id: 'p', type: 'pcb_export_pos', description: '', settings: { side: 'both' } },
      { id: 'b', type: 'sch_export_bom', description: '', settings: { field_delimiter: ',' } },
    ],
    outputs: [{ id: 'o', type: 'folder', only: [], output_path: '/tmp/mixed' }],
  });

  const r = await rpc('RunJobset', {
    session: open.body.session,
    text: jobset,
    boardText: BUCK,
    boardFileName: 'buck.kicad_pcb',
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));

  const [destination] = r.body.destinations;
  const byType = new Map(destination.jobs.map((j) => [j.type, j]));

  // The board job ran on the board, the schematic job on the schematic.
  assert.ok(byType.get('pcb_export_pos').ok, JSON.stringify(byType.get('pcb_export_pos')));
  assert.ok(byType.get('sch_export_bom').ok, JSON.stringify(byType.get('sch_export_bom')));

  const names = destination.files.map((f) => f.name);
  assert.ok(names.some((n) => n.endsWith('.pos')), names.join(', '));
  assert.ok(names.some((n) => n.endsWith('.csv')), names.join(', '));
  assert.ok(destination.ok, JSON.stringify(destination.jobs));
});

// ---------------------------------------------------------------------------
// The constraint set: the report the manager reads, and DRC driven by it.
// ---------------------------------------------------------------------------

const CONSTRAINT_SET = JSON.stringify({
  version: 1,
  rules: [
    {
      id: 'cls',
      name: 'Default class',
      enabled: true,
      priority: 0,
      scope: { kind: 'class', value: 'Default' },
      values: { clearance: 5 },
      source: 'user',
    },
    {
      id: 'net',
      name: 'One net',
      enabled: true,
      priority: 0,
      scope: { kind: 'net', value: '/SW' },
      values: { trackWidth: 0.4 },
      source: 'user',
    },
  ],
});

test('the constraint report resolves a net against its netclass', async () => {
  const open = await rpc('OpenDocument', {
    kind: 'DOCUMENT_KIND_PCB',
    fileName: 'b.kicad_pcb',
    text: BUCK,
  });
  const r = await rpc('GetConstraintReport', {
    session: open.body.session,
    text: CONSTRAINT_SET,
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((r.body.problems ?? []).length, 0, JSON.stringify(r.body.problems));

  const row = r.body.rows.find((x) => x.net === '/SW');
  assert.ok(row, r.body.rows.map((x) => x.net).join(','));
  assert.equal(row.netclass, 'Default');

  const values = JSON.parse(row.valuesJson);
  const sources = JSON.parse(row.sourcesJson);
  assert.equal(values.clearance, 5); // from the class
  assert.equal(values.trackWidth, 0.4); // the net overrides
  assert.equal(sources.clearance, 'cls');
  assert.equal(sources.trackWidth, 'net');
});

test('applying a constraint set changes what DRC finds, and clearing restores it', async () => {
  const open = await rpc('OpenDocument', {
    kind: 'DOCUMENT_KIND_PCB',
    fileName: 'b.kicad_pcb',
    text: BUCK,
  });
  const session = open.body.session;

  const baseline = await runDrc(session);

  const applied = await rpc('ApplyConstraints', { session, text: CONSTRAINT_SET });
  assert.equal(applied.status, 200, JSON.stringify(applied.body));
  assert.ok(applied.body.ok, JSON.stringify(applied.body.problems));
  assert.match(applied.body.drcText, /hasExactNetclass\('Default'\)/);

  const tightened = await runDrc(session);
  assert.ok(
    tightened.length > baseline.length,
    `a 5 mm clearance must find more than ${baseline.length}, found ${tightened.length}`,
  );

  const cleared = await rpc('ApplyConstraints', { session, text: '' });
  assert.ok(cleared.body.ok);
  const restored = await runDrc(session);
  assert.equal(restored.length, baseline.length);
});

test('a malformed constraint set is reported, not applied', async () => {
  const open = await rpc('OpenDocument', {
    kind: 'DOCUMENT_KIND_PCB',
    fileName: 'b.kicad_pcb',
    text: BUCK,
  });
  const bad = JSON.stringify({
    version: 1,
    rules: [
      {
        id: 'x',
        name: 'X',
        enabled: true,
        priority: 0,
        scope: { kind: 'net', value: 'N' },
        values: { clearance: -1 },
        source: 'user',
      },
    ],
  });

  const r = await rpc('ApplyConstraints', { session: open.body.session, text: bad });
  assert.equal(r.status, 200);
  assert.notEqual(r.body.ok, true);
  assert.ok(r.body.problems.length > 0);
  assert.match(r.body.problems[0].message, /clearance/);
});

// ---------------------------------------------------------------------------
// Live electrical feedback during a drag (extension contract, target 3)
// ---------------------------------------------------------------------------

/** `/VOUT` is 85.275 mm long on the buck board: 86 mm is one drag away. */
const LENGTH_LIMIT = JSON.stringify({
  version: 1,
  rules: [
    {
      id: 'vout-len',
      name: 'VOUT max',
      enabled: true,
      priority: 0,
      scope: { kind: 'net', value: '/VOUT' },
      values: { lengthMax: 86 },
      source: 'user',
    },
  ],
});

/** The middle of the `/VOUT` segment that runs along y = 15.825 mm. */
const DRAG_FROM = { x: '24000000', y: '15825000' };
const dragTo = (aDy) => ({ x: DRAG_FROM.x, y: String(15825000 + aDy * 1000000) });

test('a drag across a length limit reports the violation, names the rule, and commits clean', async () => {
  const open = await rpc('OpenDocument', {
    kind: 'DOCUMENT_KIND_PCB',
    fileName: 'buck.kicad_pcb',
    text: BUCK,
  });
  const session = open.body.session;

  const applied = await rpc('ApplyConstraints', { session, text: LENGTH_LIMIT });
  assert.ok(applied.body.ok, JSON.stringify(applied.body));

  const started = await rpc('StartDrag', { session, from: DRAG_FROM, layer: 'F.Cu' });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  assert.equal(started.body.ok, true, JSON.stringify(started.body));
  assert.equal(started.body.net, '/VOUT');
  assert.equal((started.body.feedback.violations ?? []).length, 0, 'the untouched route is inside');

  let crossed = null;
  let lastLength = 0;

  for (const dy of [1, 2, 3, 4, 5]) {
    const moved = await rpc('DragTo', { session, to: dragTo(dy) });

    assert.equal(moved.status, 200, JSON.stringify(moved.body));
    lastLength = Number(moved.body.feedback.length);

    const violation = (moved.body.feedback.violations ?? []).find((v) => v.kind === 'length');

    if (violation) crossed = violation;
  }

  assert.ok(crossed, `a drag past 86 mm must report a length violation (last ${lastLength})`);
  assert.equal(crossed.rule, 'VOUT max');
  assert.equal(crossed.ruleId, 'vout-len');
  assert.match(crossed.message, /Track length out of range/);
  assert.match(crossed.message, /max length 86/);
  assert.equal(crossed.severity, 'error');
  assert.ok(crossed.items.length > 0, 'the violation names the items to colour');

  const finished = await rpc('FinishDrag', { session, commit: true });
  assert.equal(finished.body.ok, true, JSON.stringify(finished.body));
  // Proto JSON leaves a zero field out, so absent means zero here.
  assert.equal(Number(finished.body.drift ?? 0), 0, 'the preview and the committed board must agree');
  assert.equal(Number(finished.body.feedback.length), lastLength);

});

test('DRC agrees with the live number for the same constraint', async () => {
  const open = await rpc('OpenDocument', {
    kind: 'DOCUMENT_KIND_PCB',
    fileName: 'buck.kicad_pcb',
    text: BUCK,
  });
  const session = open.body.session;

  // Class-scoped: a net-scoped rule reaches DRC as a generated netclass, and the
  // port's effective netclass name for an assigned net is a composite
  // ("VYZ_x,Default"), so `hasExactNetclass('VYZ_x')` matches nothing. That is a
  // gap in the constraint core's DRC mapping, recorded in the contract; the
  // class-scoped form is what proves the live number and the DRC number agree.
  const classRule = JSON.stringify({
    version: 1,
    rules: [
      {
        id: 'vout-len',
        name: 'VOUT max',
        enabled: true,
        priority: 0,
        scope: { kind: 'class', value: 'Default' },
        values: { lengthMax: 86 },
        source: 'user',
      },
    ],
  });

  const applied = await rpc('ApplyConstraints', { session, text: classRule });
  assert.ok(applied.body.ok, JSON.stringify(applied.body));

  const started = await rpc('StartDrag', { session, from: DRAG_FROM, layer: 'F.Cu' });
  assert.equal(started.body.ok, true, JSON.stringify(started.body));

  for (const dy of [1, 2, 3, 4, 5]) await rpc('DragTo', { session, to: dragTo(dy) });

  const finished = await rpc('FinishDrag', { session, commit: true });
  const live = Number(finished.body.feedback.length);

  assert.ok(live > 86 * 1000000, `the dragged route is ${live / 1e6} mm`);

  const diagnostics = await runDrc(session);
  const reported = diagnostics.find((d) => /Track length out of range/.test(d.message));

  assert.ok(reported, diagnostics.map((d) => d.message).join(' || '));
  assert.match(reported.message, /VOUT max/);
});

test('a drag thrown away leaves the route, and its length, untouched', async () => {
  const open = await rpc('OpenDocument', {
    kind: 'DOCUMENT_KIND_PCB',
    fileName: 'buck.kicad_pcb',
    text: BUCK,
  });
  const session = open.body.session;

  const started = await rpc('StartDrag', { session, from: DRAG_FROM, layer: 'F.Cu' });
  assert.equal(started.body.ok, true, JSON.stringify(started.body));
  const before = Number(started.body.feedback.length);

  await rpc('DragTo', { session, to: dragTo(5) });

  const cancelled = await rpc('FinishDrag', { session, commit: false });
  assert.notEqual(cancelled.body.ok, true);

  const again = await rpc('StartDrag', { session, from: DRAG_FROM, layer: 'F.Cu' });
  assert.equal(Number(again.body.feedback.length), before);
  await rpc('FinishDrag', { session, commit: false });
});

test('the drag does not disturb clearance checking', async () => {
  const open = await rpc('OpenDocument', {
    kind: 'DOCUMENT_KIND_PCB',
    fileName: 'buck.kicad_pcb',
    text: BUCK,
  });
  const session = open.body.session;

  const before = await runDrc(session);

  const started = await rpc('StartDrag', { session, from: DRAG_FROM, layer: 'F.Cu' });
  assert.equal(started.body.ok, true, JSON.stringify(started.body));

  await rpc('DragTo', { session, to: dragTo(5) });

  // The preview is in a branch of the router's node; the board itself is untouched,
  // so a DRC run in the middle of a drag sees exactly what it saw before it.
  const during = await runDrc(session);
  assert.deepEqual(during, before);

  await rpc('FinishDrag', { session, commit: false });

  const after = await runDrc(session);
  assert.deepEqual(after, before);
});

test('the p95 of a drag event is under 10 ms on the buck board at four layers', async () => {
  const open = await rpc('OpenDocument', {
    kind: 'DOCUMENT_KIND_PCB',
    fileName: 'buck.kicad_pcb',
    text: BUCK,
  });
  const session = open.body.session;

  // Board Setup > Board Editor > Copper layers.
  const layers = await rpc('UpdateSettings', { session, copperLayers: 4 });
  assert.equal(layers.body.applied, 1, JSON.stringify(layers.body));

  const applied = await rpc('ApplyConstraints', { session, text: LENGTH_LIMIT });
  assert.ok(applied.body.ok, JSON.stringify(applied.body));

  const started = await rpc('StartDrag', { session, from: DRAG_FROM, layer: 'F.Cu' });
  assert.equal(started.body.ok, true, JSON.stringify(started.body));

  const samples = [];
  const events = 200;

  for (let i = 0; i < events; i++) {
    // Back and forth between 1 mm and 5 mm: every event changes the geometry,
    // so every event pays the full incremental cost.
    const dy = 1 + (i % 5);
    const t0 = performance.now();
    const moved = await rpc('DragTo', { session, to: dragTo(dy) });
    samples.push(performance.now() - t0);
    assert.equal(moved.status, 200);
  }

  await rpc('FinishDrag', { session, commit: false });

  samples.sort((a, b) => a - b);

  const p50 = samples[Math.floor(events * 0.5)];
  const p95 = samples[Math.floor(events * 0.95)];
  const worst = samples[events - 1];

  console.log(
    `drag event over RPC: p50 ${p50.toFixed(2)} ms, p95 ${p95.toFixed(2)} ms, worst ${worst.toFixed(2)} ms (${events} events)`,
  );

  assert.ok(p95 <= 10, `p95 ${p95.toFixed(2)} ms must be within the 10 ms budget`);
});
