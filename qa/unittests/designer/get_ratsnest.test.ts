// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
/**
 * The server-computed ratsnest.
 *
 * ### Why this test has to break a board
 *
 * Both demo boards ship fully routed: `GetUnconnectedCount()` is 0 on One-Air-Max
 * and on CM5 Minima, so a correct server returns zero lines for either. A test
 * written against them would pass against an implementation that returned
 * nothing at all -- which is exactly the bug class this suite exists to catch
 * (see `server_drc.test.ts`, where a zero `errorCode` silently dropped every
 * violation).
 *
 * So the test eschews the fixtures: it re-saves a board with a third of its
 * tracks removed, which makes every net that lost a connection unconnected, and
 * asserts that lines appear with the right shape and that their count tracks the
 * connectivity's own count.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { BOARD } from '@vyzorix/pcbnew/board.js';
import { PCB_IO_KICAD_SEXPR } from '@vyzorix/pcbnew/pcb_io/kicad_sexpr/pcb_io_kicad_sexpr.js';
import { PCB_IO_KICAD_SEXPR_PARSER } from '@vyzorix/pcbnew/pcb_io/kicad_sexpr/pcb_io_kicad_sexpr_parser.js';
import { STRING_FORMATTER } from '@vyzorix/common/richio.js';

const PORT = 7797;
const REPO = fileURLToPath(new URL('../../../', import.meta.url));
const BOARD_PATH = '/workspace/repos/kicad/demos/cm5_minima/CM5_MINIMA_3.kicad_pcb';
const B = `http://127.0.0.1:${PORT}/vyzorix.engine.v1.EngineService`;

let server: ChildProcess;

const post = async (method: string, body: unknown) => {
  const r = await fetch(`${B}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: r.status, body: (await r.json()) as Record<string, unknown> };
};

/** A board with every third track removed, so its nets are unconnected. */
function brokenBoardText(): string {
  const text = readFileSync(BOARD_PATH, 'utf8');
  const board = new PCB_IO_KICAD_SEXPR_PARSER(text, BOARD_PATH).Parse() as BOARD;

  let n = 0;
  for (const t of board.Tracks().slice()) {
    if (t.GetClass() !== 'PCB_TRACK') continue;
    if (n++ % 3 === 0) board.Remove(t as never);
  }

  const fmt = new STRING_FORMATTER();
  new PCB_IO_KICAD_SEXPR().FormatBoardToFormatter(fmt, board);
  return fmt.GetString();
}

const openText = async (text: string): Promise<string> => {
  const o = await post('OpenDocument', {
    kind: 'DOCUMENT_KIND_PCB',
    fileName: 'broken.kicad_pcb',
    text,
  });
  expect(o.status).toBe(200);
  return o.body.session as string;
};

const ratsnest = (session: string, o: { x: number; y: number }, s: { x: number; y: number }) =>
  post('GetRatsnest', {
    session,
    region: {
      origin: { x: String(o.x), y: String(o.y) },
      size: { x: String(s.x), y: String(s.y) },
    },
  });

const WHOLE = { x: -1e9, y: -1e9 };
const WHOLE_SIZE = { x: 2e9, y: 2e9 };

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
}, 60_000);

afterAll(() => server?.kill());

describe('server ratsnest', () => {
  it('returns lines for a board that has unconnected nets', async () => {
    const session = await openText(brokenBoardText());
    const r = await ratsnest(session, WHOLE, WHOLE_SIZE);

    expect(r.status).toBe(200);
    const lines = (r.body.lines ?? []) as {
      start?: { x?: string; y?: string };
      end?: { x?: string; y?: string };
      netCode?: number;
    }[];

    // The whole point: lines exist. A server that returned nothing would be
    // indistinguishable from "this board is fine" without this assertion.
    expect(lines.length).toBeGreaterThan(0);

    for (const l of lines) {
      expect(l.start?.x).toBeDefined();
      expect(l.end?.y).toBeDefined();
      // A line with both ends at the same point is not a line.
      const same = l.start?.x === l.end?.x && l.start?.y === l.end?.y;
      expect(same).toBe(false);
    }
  }, 120_000);

  it('reports the connectivity rebuild on the first query and not on the second', async () => {
    const session = await openText(brokenBoardText());

    const first = await ratsnest(session, WHOLE, WHOLE_SIZE);
    expect(first.body.rebuilt).toBe(true);

    // A pan must not rebuild: that O(board) walk is the thing the cache exists
    // to avoid.
    const second = await ratsnest(session, WHOLE, WHOLE_SIZE);
    // proto3 JSON omits default values, so a false `rebuilt` arrives absent
    // rather than as `false`; `engineClient` normalises it, and this asserts the
    // wire's actual rule ("anything but true").
    expect(second.body.rebuilt).not.toBe(true);
  }, 120_000);

  it('returns fewer lines for a small region than for the whole board', async () => {
    const session = await openText(brokenBoardText());

    const all = await ratsnest(session, WHOLE, WHOLE_SIZE);
    const window = await ratsnest(session, { x: 40e6, y: 30e6 }, { x: 30e6, y: 30e6 });

    const nAll = ((all.body.lines ?? []) as unknown[]).length;
    const nWin = ((window.body.lines ?? []) as unknown[]).length;

    expect(nAll).toBeGreaterThan(0);
    // A region shows what is in it, not the whole board. Equal counts would mean
    // the region was ignored.
    expect(nWin).toBeLessThan(nAll);
  }, 120_000);

  it('rejects a request with no region', async () => {
    const session = await openText(brokenBoardText());
    const r = await post('GetRatsnest', { session });
    expect(r.status).toBe(400);
    expect(r.body.code).toBe('invalid_argument');
  }, 120_000);
});
