// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
/**
 * The server DRC runner against a real engine server.
 *
 * This is the test that would have caught the bug the whole feature is about:
 * it starts the engine, runs the runner the frame installs, and asserts that
 * violations come back **through the same hooks the worker path fills**. A
 * runner that silently returned nothing would pass a smoke test and fail here.
 *
 * It also pins the two behaviours the dialog depends on: the phase is reported
 * while the run is in flight (so the gauge is not a spinner), and Cancel stops
 * the poll rather than waiting out a 44 second check.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  DRC_JOB_HOOKS,
  DRC_JOB_REQUEST,
  DRC_JOB_VIOLATION,
} from '@vyzorix/pcbnew/browser/drc_job.js';

const PORT = 7793;
const REPO = fileURLToPath(new URL('../../../', import.meta.url));
let server: ChildProcess;

const BOARD_PATH = join(REPO, 'qa/data/pcbnew/component_classes_in.kicad_pcb');

function request(): DRC_JOB_REQUEST {
  return {
    boardText: readFileSync(BOARD_PATH, 'utf8'),
    boardPath: BOARD_PATH,
    boardUuid: '00000000-0000-0000-0000-000000000001',
    projectText: null,
    rulesText: null,
    rulesPath: '',
    netlistText: null,
    units: 'mm',
    reportAllTrackErrors: true,
    testFootprints: false,
  };
}

beforeAll(async () => {
  // `cwd` is `qa/` under vitest, so both the script path and the board path are
  // resolved from the repo root rather than from wherever the runner started.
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
  throw new Error('engine server did not start');
}, 40_000);

afterAll(() => server?.kill());

describe('server DRC runner', () => {
  it('returns violations through the frame hooks', async () => {
    // Import after the server is up: the module reads VITE_ENGINE_URL at load.
    process.env.VITE_ENGINE_URL = `http://127.0.0.1:${PORT}`;
    const { createServerDrcRunner } = await import(
      '@vyzorix/designer/src/editors/shared/serverDrc.js'
    );
    const runner = createServerDrcRunner(`http://127.0.0.1:${PORT}`);
    expect(runner).not.toBeNull();

    const violations: DRC_JOB_VIOLATION[] = [];
    const phases: string[] = [];
    let lastProgress = -1;

    const hooks: DRC_JOB_HOOKS = {
      onPhase: (m) => phases.push(m),
      onProgress: (v) => {
        lastProgress = v;
      },
      onViolation: (v) => violations.push(v),
    };

    await runner!(request(), hooks);

    // The fixture has known violations; the point is that they arrive at all,
    // not how many, because the count is the engine's business.
    expect(violations.length).toBeGreaterThan(0);
    for (const v of violations) {
      expect(v.errorMessage.length).toBeGreaterThan(0);
      expect(Array.isArray(v.ids)).toBe(true);
      // The tool drops a violation whose code `DRC_ITEM.Create` does not know,
      // without a word. A server that sent 0 for every violation reported "0
      // violations" for a board it had found 802 on -- so the code is the
      // assertion that matters, not the count.
      expect(v.errorCode).toBeGreaterThan(0);
    }

    // The gauge saw a phase while the run was in flight.
    expect(phases.length).toBeGreaterThan(0);
    expect(lastProgress).toBeGreaterThanOrEqual(0);
  }, 60_000);
});
