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
