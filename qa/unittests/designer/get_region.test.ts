// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
/**
 * `GetRegion` and the zone-fill trim, against a real engine server.
 *
 * The property that matters is not "a region query returns something" -- it is
 * that a *smaller* region returns *fewer, smaller* items than a big one. A
 * server that ignored the region would pass the first and fail this, which is
 * the shape of the bug this feature exists to fix.
 *
 * The zone case gets its own assertion because it is 99% of the payload: a
 * filled zone is one item and three quarters of a megabyte, so a query that
 * returns "26 items" can still be unusable if the fill comes with them.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const PORT = 7795;
const REPO = fileURLToPath(new URL('../../../', import.meta.url));
// Absolute, not joined: `join` with a leading-slash path appends it.
const BOARD = '/workspace/repos/kicad/demos/openair-max/One-Air-Max.kicad_pcb';
const SMALL = join(REPO, 'qa/data/pcbnew/component_classes_in.kicad_pcb');

let server: ChildProcess;
const B = `http://127.0.0.1:${PORT}/vyzorix.engine.v1.EngineService`;

const post = async (method: string, body: unknown) => {
  const r = await fetch(`${B}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: r.status, body: (await r.json()) as Record<string, unknown> };
};

const open = async (path: string) => {
  const o = await post('OpenDocument', {
    kind: 'DOCUMENT_KIND_PCB',
    fileName: path.split('/').pop(),
    text: readFileSync(path, 'utf8'),
  });
  expect(o.status).toBe(200);
  return o.body.session as string;
};

interface Item {
  text: string;
  type: string;
}
const region = async (
  session: string,
  o: { x: number; y: number },
  s: { x: number; y: number },
  omitZoneFill: boolean,
): Promise<Item[]> => {
  const r = await post('GetRegion', {
    session,
    region: {
      origin: { x: String(o.x), y: String(o.y) },
      size: { x: String(s.x), y: String(s.y) },
    },
    intersecting: true,
    omitZoneFill,
  });
  expect(r.status).toBe(200);
  return (r.body.items ?? []) as Item[];
};

const bytes = (items: Item[]): number => items.reduce((n, i) => n + i.text.length, 0);

beforeAll(async () => {
  server = spawn('node', [join(REPO, 'server/engine/main.mjs'), '--port', String(PORT)], {
    cwd: REPO,
    stdio: 'ignore',
  });
  for (let i = 0; i < 80; i++) {
    try {
      await fetch(`http://127.0.0.1:${PORT}/`, { method: 'POST', body: '{}' });
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  throw new Error('engine did not start');
}, 40_000);

afterAll(() => server?.kill());

describe('GetRegion', () => {
  it('returns nothing for a region with nothing in it', async () => {
    const s = await open(SMALL);
    expect(await region(s, { x: 9e9, y: 9e9 }, { x: 1000, y: 1000 }, false)).toHaveLength(0);
  });

  it('returns fewer items for a smaller region', async () => {
    const s = await open(BOARD);
    const all = await region(s, { x: -1e9, y: -1e9 }, { x: 2e9, y: 2e9 }, true);
    const window = await region(s, { x: 60e6, y: 40e6 }, { x: 40e6, y: 40e6 }, true);

    expect(all.length).toBeGreaterThan(window.length);
    expect(all.length).toBeGreaterThan(100);
    expect(window.length).toBeGreaterThan(0);
  }, 60_000);

  it('drops a zone fill, which is nearly all of the payload', async () => {
    const s = await open(BOARD);
    // The same window, with and without the fill. On this board one zone's
    // filled_polygon is ~779 KB, so the difference is two orders of magnitude.
    const withFill = await region(s, { x: 60e6, y: 40e6 }, { x: 40e6, y: 40e6 }, false);
    const noFill = await region(s, { x: 60e6, y: 40e6 }, { x: 40e6, y: 40e6 }, true);

    expect(withFill.length).toBe(noFill.length); // same items, less text
    expect(bytes(withFill)).toBeGreaterThan(bytes(noFill) * 10);
    // ...and no filled_polygon survives the trim.
    for (const item of noFill) expect(item.text.includes('(filled_polygon')).toBe(false);
    // The outline is still there, so the zone can still be recognised.
    const zone = noFill.find((i) => i.text.includes('(zone'));
    if (zone) expect(zone.text.includes('(polygon')).toBe(true);
  }, 60_000);

  it('rejects a request with no region', async () => {
    const s = await open(SMALL);
    const r = await post('GetRegion', { session: s, intersecting: true });
    expect(r.status).toBe(400);
    expect(r.body.code).toBe('invalid_argument');
  });
});
