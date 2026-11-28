// Exercise GetRegion on a real board.
import { readFileSync } from 'node:fs';

const B = 'http://127.0.0.1:7719/vyzorix.engine.v1.EngineService';
const post = async (m, b) => {
  const r = await fetch(`${B}/${m}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(b),
  });
  return { status: r.status, body: await r.json() };
};

const text = readFileSync('qa/data/pcbnew/component_classes_in.kicad_pcb', 'utf8');
const open = await post('OpenDocument', { kind: 'DOCUMENT_KIND_PCB', fileName: 't.kicad_pcb', text });
const session = open.body.session;
console.log('opened:', session ? 'ok' : JSON.stringify(open.body));

const region = async (label, o, s) => {
  const r = await post('GetRegion', {
    session,
    region: { origin: { x: String(o.x), y: String(o.y) }, size: { x: String(s.x), y: String(s.y) } },
    intersecting: true,
  });
  const items = r.body.items ?? [];
  console.log(
    `${label.padEnd(14)} -> ${r.status}  items ${String(items.length).padStart(6)}  truncated ${r.body.truncated}` +
      (items[0] ? `   e.g. ${items[0].type}` : ''),
  );
  return items;
};

// The whole board: this is the number the client downloads today.
const all = await region('whole board', { x: -1e9, y: -1e9 }, { x: 2e9, y: 2e9 });
// A viewport-sized window, which is the number it should download.
const win = await region('viewport', { x: 120e6, y: 90e6 }, { x: 30e6, y: 30e6 });
// Nothing there.
await region('empty corner', { x: 9e9, y: 9e9 }, { x: 1000, y: 1000 });

if (all.length > 0 && win.length > 0) {
  console.log(
    `\nreduction: ${all.length} -> ${win.length} items ` +
      `(${(100 - (win.length / all.length) * 100).toFixed(0)}% less to draw)`,
  );
}
if (win[0]) console.log('sample item text:', win[0].text.replace(/\s+/g, ' ').slice(0, 90));
process.exit(0);
