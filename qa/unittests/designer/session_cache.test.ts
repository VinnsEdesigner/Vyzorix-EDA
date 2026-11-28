// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
/**
 * The content-keyed session cache.
 *
 * This is the feature that decides whether an off-device engine is usable at
 * all: without it every open re-uploads the board (3.2 MB measured on a small
 * one), and a cloud engine costs seconds per open on any real link. With it a
 * re-open is a hash and a lookup.
 *
 * The tests that matter are the ones about *not* reusing: a different board must
 * not get someone else's session, and a miss must say so rather than parse an
 * empty document.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const PORT = 7799;
const REPO = fileURLToPath(new URL('../../../', import.meta.url));
const CM5 = '/workspace/repos/kicad/demos/cm5_minima/CM5_MINIMA_3.kicad_pcb';
const OPENAIR = '/workspace/repos/kicad/demos/openair-max/One-Air-Max.kicad_pcb';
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

const hashOf = (path: string): { text: string; hash: string } => {
  const text = readFileSync(path, 'utf8');
  return { text, hash: createHash('sha256').update(text).digest('hex') };
};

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

describe('content-keyed session cache', () => {
  it('a probe with no bytes and no session is not_found, not an error', async () => {
    const { hash } = hashOf(CM5);
    const r = await post('OpenDocument', {
      kind: 'DOCUMENT_KIND_PCB',
      fileName: 'b.kicad_pcb',
      text: '',
      contentHash: hash,
    });
    // `not_found` -> 404. The client sends the bytes on this answer; it must not
    // be a 500, which would read as a fault worth logging.
    expect(r.status).toBe(404);
    expect(r.body.code).toBe('not_found');
  }, 60_000);

  it('loads with the bytes, then re-opens with only the hash', async () => {
    const { text, hash } = hashOf(CM5);

    const cold = await post('OpenDocument', {
      kind: 'DOCUMENT_KIND_PCB',
      fileName: 'b.kicad_pcb',
      text,
      contentHash: hash,
    });
    expect(cold.status).toBe(200);
    expect(cold.body.reused).not.toBe(true); // absent on a first load (proto3 default)
    const session = cold.body.session as string;

    const warm = await post('OpenDocument', {
      kind: 'DOCUMENT_KIND_PCB',
      fileName: 'b.kicad_pcb',
      text: '',
      contentHash: hash,
    });
    expect(warm.status).toBe(200);
    expect(warm.body.reused).toBe(true);
    // The same board, not a re-parse of nothing.
    expect(warm.body.session).toBe(session);
    expect((warm.body.summary as { trackCount: number }).trackCount).toBe(
      (cold.body.summary as { trackCount: number }).trackCount,
    );
  }, 120_000);

  it('does not hand one board’s session to another', async () => {
    const a = hashOf(CM5);
    const b = hashOf(OPENAIR);

    const first = await post('OpenDocument', {
      kind: 'DOCUMENT_KIND_PCB',
      fileName: 'a.kicad_pcb',
      text: a.text,
      contentHash: a.hash,
    });
    expect(first.status).toBe(200);

    // B's digest names nothing held, and no bytes were sent: not_found, and no
    // chance of drawing A's board under B's name.
    const second = await post('OpenDocument', {
      kind: 'DOCUMENT_KIND_PCB',
      fileName: 'b.kicad_pcb',
      text: '',
      contentHash: b.hash,
    });
    expect(second.status).toBe(404);
  }, 120_000);

  it('forgets the session when the document is closed', async () => {
    const { text, hash } = hashOf(CM5);

    const cold = await post('OpenDocument', {
      kind: 'DOCUMENT_KIND_PCB',
      fileName: 'c.kicad_pcb',
      text,
      contentHash: hash,
    });
    await post('CloseDocument', { session: cold.body.session });

    // A closed session must not still be "held", or the client would be told to
    // skip the bytes for a board the server no longer has.
    const probe = await post('OpenDocument', {
      kind: 'DOCUMENT_KIND_PCB',
      fileName: 'c.kicad_pcb',
      text: '',
      contentHash: hash,
    });
    expect(probe.status).toBe(404);
  }, 120_000);
});
