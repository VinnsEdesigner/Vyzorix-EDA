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
    kind: 'DOCUMENT_KIND_SCHEMATIC',
    fileName: 'x.kicad_sch',
    text: '',
  });
  // Connect maps `unimplemented` to 501, which is exactly right: the server
  // understood the request and does not offer that document kind yet.
  assert.equal(r.status, 501);
  assert.match(r.body.message, /not implemented/i);
});
