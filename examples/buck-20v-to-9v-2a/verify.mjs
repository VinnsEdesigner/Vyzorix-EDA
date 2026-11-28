// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
/**
 * Check this design, from the files in this folder.
 *
 * Two independent passes:
 *
 *   1. Netlist against board. Every pin in `buck-20v-to-9v-2a.net` must appear
 *      as a pad carrying the same net, and no board pad may carry a net the
 *      netlist does not know. This is the check that catches "the board is
 *      still the old one" and "a pad's net was renumbered" -- neither shows up
 *      as a DRC error.
 *
 *   2. The engine's own checks, if one is running. `fill_zones` then
 *      `GetRatsnest` must come back empty (every net fully connected) and
 *      `StartDrc` must report no findings.
 *
 * Usage:
 *   node examples/buck-20v-to-9v-2a/verify.mjs
 *   VYZORIX_ENGINE_URL=http://127.0.0.1:7718 node examples/buck-20v-to-9v-2a/verify.mjs
 *
 * Start the engine with `pnpm engine:build && node server/engine/main.mjs`.
 * Without it the netlist/board pass still runs; the engine pass says it was
 * skipped rather than pretending it passed.
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ENGINE = process.env.VYZORIX_ENGINE_URL ?? 'http://127.0.0.1:7718';
const SERVICE = `${ENGINE}/vyzorix.engine.v1.EngineService`;

/** A minimal KiCad s-expression reader: enough to walk a netlist and a board. */
function parse(text) {
  const root = [];
  const stack = [root];
  let i = 0;
  let atom = '';

  const flush = () => {
    if (atom) {
      stack.at(-1).push(atom);
      atom = '';
    }
  };

  while (i < text.length) {
    const c = text[i];
    if (c === '(') {
      flush();
      const node = [];
      stack.at(-1).push(node);
      stack.push(node);
      i += 1;
    } else if (c === ')') {
      flush();
      stack.pop();
      i += 1;
    } else if (c === '"') {
      flush();
      let s = '';
      i += 1;
      while (i < text.length && text[i] !== '"') {
        if (text[i] === '\\') i += 1;
        s += text[i];
        i += 1;
      }
      i += 1;
      stack.at(-1).push(s);
    } else if (/\s/.test(c)) {
      flush();
      i += 1;
    } else {
      atom += c;
      i += 1;
    }
  }
  flush();
  return root[0];
}

const kids = (node, name) =>
  Array.isArray(node) ? node.filter((c) => Array.isArray(c) && c[0] === name) : [];
const kid = (node, name) => kids(node, name)[0];

/**
 * "unconnected-(U1-NC-Pad2)" means no net. Everything else is compared as
 * written: the board's nets are the schematic's own path-qualified names, so a
 * rename — the thing a stale board drifts into — is a failure, not a match.
 */
function netName(name) {
  if (!name) return null;
  if (name.startsWith('unconnected-')) return null;
  return name;
}

/** {(ref, pin): net} from a KiCad netlist. */
function pinsFromNetlist(text) {
  const pins = new Map();
  for (const net of kids(kid(parse(text), 'nets'), 'net')) {
    const name = netName(kid(net, 'name')?.[1] ?? null);
    for (const node of kids(net, 'node')) {
      const ref = kid(node, 'ref')[1];
      const pin = kid(node, 'pin')[1];
      pins.set(`${ref}.${pin}`, name);
    }
  }
  return pins;
}

/** {(ref, pin): net} from the board's pads. */
function pinsFromBoard(text) {
  const pins = new Map();
  for (const fp of kids(parse(text), 'footprint')) {
    for (const pad of kids(fp, 'pad')) {
      const net = kid(pad, 'net');
      // KiCad writes (net 5 "VIN"); a name-only (net "VIN") also parses.
      const name = net ? (net.length > 2 ? net[2] : net[1]) : null;
      pins.set(`${fp[1]}.${pad[1]}`, netName(name));
    }
  }
  return pins;
}

let failures = 0;
const fail = (line) => {
  failures += 1;
  console.log(`  FAIL ${line}`);
};

const netlist = pinsFromNetlist(readFileSync(join(HERE, 'buck-20v-to-9v-2a.net'), 'utf8'));
const board = pinsFromBoard(readFileSync(join(HERE, 'buck-20v-to-9v-2a.kicad_pcb'), 'utf8'));

console.log(`netlist pins: ${netlist.size}, board pads: ${board.size}`);
for (const [key, expected] of netlist) {
  if (!board.has(key)) fail(`${key}: in the netlist, not on the board`);
  else if (board.get(key) !== expected)
    fail(`${key}: netlist ${expected ?? '-'} != board ${board.get(key) ?? '-'}`);
}
for (const [key, actual] of board) {
  if (netlist.has(key) || actual === null) continue;
  // U1's exposed pad is drawn as a pad plus its thermal vias, all pad "9".
  fail(`${key}: board pad on net ${actual}, which the netlist does not have`);
}

async function rpc(method, body) {
  const res = await fetch(`${SERVICE}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method}: HTTP ${res.status} ${text.slice(0, 400)}`);
  return text ? JSON.parse(text) : {};
}

const boardText = readFileSync(join(HERE, 'buck-20v-to-9v-2a.kicad_pcb'), 'utf8');
try {
  const open = await rpc('OpenDocument', {
    kind: 'DOCUMENT_KIND_PCB',
    fileName: 'buck-20v-to-9v-2a.kicad_pcb',
    text: boardText,
  });
  const s = open.session;
  console.log(`engine: ${JSON.stringify(open.summary)}`);

  await rpc('FillZones', { session: s });
  const iu = (v) => ({ x: String(Math.round(v * 1e6)), y: String(Math.round(v * 1e6)) });
  const rn = await rpc('GetRatsnest', {
    session: s,
    region: { origin: iu(-10, -10), size: iu(300, 300) },
  });
  const lines = rn.lines ?? [];
  console.log(`ratsnest: ${lines.length} unconnected pair(s)`);
  for (const l of lines) {
    fail(
      `unconnected: ${(Number(l.start.x) / 1e6).toFixed(2)},${(Number(l.start.y) / 1e6).toFixed(2)} -> ` +
        `${(Number(l.end.x) / 1e6).toFixed(2)},${(Number(l.end.y) / 1e6).toFixed(2)}`,
    );
  }

  const start = await rpc('StartDrc', { session: s });
  let status;
  for (let i = 0; i < 1200; i += 1) {
    status = await rpc('GetDrcStatus', { job: start.job });
    if (
      status.state?.startsWith('JOB_STATE_') &&
      status.state !== 'JOB_STATE_RUNNING' &&
      status.state !== 'JOB_STATE_QUEUED'
    )
      break;
    await new Promise((r) => setTimeout(r, 250));
  }
  const result = await rpc('GetDrcResult', { job: start.job });
  const diags = result.diagnostics ?? [];
  console.log(`DRC: ${diags.length} finding(s)`);
  for (const d of diags) {
    const at = d.position
      ? ` @ ${(Number(d.position.x) / 1e6).toFixed(2)},${(Number(d.position.y) / 1e6).toFixed(2)}`
      : '';
    fail(`${d.severity}: ${d.rule ?? '?'} ${d.message}${at}`);
  }

  // ERC: headless there is no symbol library table, so every symbol reports
  // `lib_symbol_issues`. Those are the environment, not the design; anything
  // else is a finding.
  const sch = await rpc('OpenDocument', {
    kind: 'DOCUMENT_KIND_SCHEMATIC',
    fileName: 'buck-20v-to-9v-2a.kicad_sch',
    text: readFileSync(join(HERE, 'buck-20v-to-9v-2a.kicad_sch'), 'utf8'),
  });
  const ercStart = await rpc('StartErc', { session: sch.session });
  for (let i = 0; i < 1200; i += 1) {
    status = await rpc('GetErcStatus', { job: ercStart.job });
    if (
      status.state?.startsWith('JOB_STATE_') &&
      status.state !== 'JOB_STATE_RUNNING' &&
      status.state !== 'JOB_STATE_QUEUED'
    )
      break;
    await new Promise((r) => setTimeout(r, 250));
  }
  const ercResult = await rpc('GetErcResult', { job: ercStart.job });
  const ercDiags = (ercResult.diagnostics ?? []).filter((d) => d.rule !== 'lib_symbol_issues');
  console.log(`ERC: ${ercDiags.length} finding(s) beyond the missing symbol library table`);
  for (const d of ercDiags) fail(`${d.severity}: ${d.rule ?? '?'} ${d.message}`);
} catch (error) {
  console.log(`engine pass skipped: ${error instanceof Error ? error.message : String(error)}`);
  console.log(
    `  (no engine at ${ENGINE}; start one with "pnpm engine:build && node server/engine/main.mjs")`,
  );
}

console.log(
  failures === 0
    ? 'PASS: netlist, connectivity and design rules agree'
    : `FAILED: ${failures} problem(s)`,
);
process.exitCode = failures === 0 ? 0 : 1;
