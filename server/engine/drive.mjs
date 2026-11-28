// Drive the engine server over Connect's JSON protocol.
import { readFileSync } from 'node:fs';

const BASE = 'http://127.0.0.1:7718/vyzorix.engine.v1.EngineService';
const BOARD = '/workspace/repos/vyzorix-eda/qa/data/pcbnew/component_classes_in.kicad_pcb';

async function rpc(method, body) {
  const res = await fetch(`${BASE}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method}: HTTP ${res.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : {};
}

const text = readFileSync(BOARD, 'utf8');
console.log(`board text: ${(text.length / 1024).toFixed(0)} KB\n`);

// 1. Open.
const open = await rpc('OpenDocument', {
  kind: 'DOCUMENT_KIND_PCB',
  fileName: 'component_classes_in.kicad_pcb',
  text,
});
const session = open.session;
console.log('OpenDocument  ->', JSON.stringify(open.summary));
console.log('  session:', session);

// 2. Read it back.
const got = await rpc('GetDocument', { session });
console.log(
  `GetDocument   -> ${(got.text.length / 1024).toFixed(0)} KB, version ${got.version}, modified ${got.modified}`,
);

// 3. Add a track through the edit path.
const edit = await rpc('ApplyEdits', {
  session,
  label: 'Add track from gRPC',
  baseVersion: got.version,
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
console.log(
  `ApplyEdits    -> version ${edit.version}, upserted ${(edit.upserted ?? []).length}, removed ${(edit.removed ?? []).length}`,
);
if (edit.notices?.length) console.log('  notices:', edit.notices);

// 4. Undo it.
const undo = await rpc('Undo', { session });
console.log(`Undo          -> applied ${undo.applied}, version ${undo.version}`);

// 5. Redo it.
const redo = await rpc('Redo', { session });
console.log(`Redo          -> applied ${redo.applied}, version ${redo.version}`);

// 6. Save.
const saved = await rpc('SaveDocument', { session });
console.log(
  `SaveDocument  -> ${(saved.text.length / 1024).toFixed(0)} KB, version ${saved.version}`,
);

// 7. A stale write must be refused.
const stale = await rpc('ApplyEdits', {
  session,
  label: 'stale',
  baseVersion: '1',
  operations: [],
}).then(
  () => 'ACCEPTED (bug)',
  (e) => e.message.slice(0, 80),
);
console.log(`Stale write   -> ${stale}`);

// 8. DRC: start, poll, collect.
const started = await rpc('StartDrc', { session });
console.log(`\nStartDrc      -> job ${started.job}`);
const t0 = Date.now();
for (;;) {
  const st = await rpc('GetDrcStatus', { job: started.job });
  if (st.state !== 'JOB_STATE_RUNNING') {
    console.log(`  state: ${st.state} after ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    if (st.state === 'JOB_STATE_DONE') {
      const r = await rpc('GetDrcResult', { job: started.job });
      console.log(
        `  diagnostics: ${(r.diagnostics ?? []).length}, elapsed ${(r.elapsedSeconds ?? 0).toFixed(1)}s`,
      );
      for (const d of (r.diagnostics ?? []).slice(0, 3))
        console.log(`    [${d.severity}] ${d.message}`);
    } else {
      console.log('  error:', st.error);
    }
    break;
  }
  await new Promise((r) => setTimeout(r, 1000));
}

await rpc('CloseDocument', { session });
console.log('\nCloseDocument -> ok');
