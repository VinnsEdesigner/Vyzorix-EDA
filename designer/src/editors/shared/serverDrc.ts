// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
/**
 * DRC on the engine server.
 *
 * This is the `DrcRemoteRunner` the frame gets: it opens the board on the
 * server, runs the job, and replays the server's diagnostics through the same
 * hooks the worker path fills. Everything above `RunDrcJob` -- the DRC dialog,
 * the marker list, the progress gauge, Cancel -- is untouched, because the
 * contract it sees is identical.
 *
 * ### Why the board is re-opened per run
 *
 * A server session holds a whole board (the 81 MB Jetson board measured 787 MB
 * resident, and sessions are capped at four for that reason). Keeping one open
 * between runs would be a board's worth of memory held for a dialog the user
 * may never reopen. So the run opens, checks, and closes, which costs one parse
 * on the server -- milliseconds there, against the 44 seconds the check itself
 * takes.
 *
 * ### What crosses back
 *
 * Diagnostics, not markers. A marker is a `BOARD_ITEM` bound to the local
 * board, so the server cannot send one; it sends the rule, the message, the
 * item ids and the position, and this side builds what the dialog needs. That
 * is the same data `DRC_JOB_VIOLATION` already carries.
 */

import type { DRC_JOB_HOOKS, DRC_JOB_REQUEST } from '@vyzorix/pcbnew/browser/drc_job.js';
import { setDrcRemoteRunner } from '@vyzorix/pcbnew/browser/drc_backend.js';
import { createClient } from '@connectrpc/connect';
import { createConnectTransport } from '@connectrpc/connect-web';
import { DocumentKind, EngineService } from '../../gen/vyzorix/engine/v1/engine_pb.js';
import { engineClient, engineUrl } from './engineClient.js';
import type { DrcRemoteRunner } from '@vyzorix/pcbnew/browser/drc_backend.js';

/**
 * Run one DRC job on the server.
 *
 * Rejects rather than falling back to the worker on failure: a caller that
 * asked for the server and silently got the tab would not know which one was
 * slow, and the frame's contract is "this resolves when the job is done".
 */
async function runOnServer(
  request: DRC_JOB_REQUEST,
  hooks: DRC_JOB_HOOKS,
  client = engineClient(),
): Promise<void> {
  const c = client;
  if (!c) throw new Error('DRC server backend installed without an engine client');

  hooks.onPhase('Opening the board on the server...');

  const opened = await c.openDocument({
    kind: DocumentKind.PCB,
    fileName: request.boardPath,
    text: request.boardText,
    projectText: request.projectText ?? '',
    rulesText: request.rulesText ?? '',
  });

  try {
    if (hooks.isCancelled?.()) return;

    const started = await c.startDrc({ session: opened.session });

    // Poll. The server reports the phase the engine is in, which is what the
    // dialog's gauge shows, so the wait is legible rather than a spinner.
    for (;;) {
      if (hooks.isCancelled?.()) {
        await c.cancelJob({ job: started.job }).catch(() => {});
        return;
      }

      const status = await c.getDrcStatus({ job: started.job });

      if (status.phase) hooks.onPhase(status.phase);
      if (status.progress >= 0) hooks.onProgress(status.progress);

      if (status.state === 1 /* JOB_STATE_RUNNING */) {
        await new Promise((r) => setTimeout(r, 400));
        continue;
      }
      if (status.state === 4 /* JOB_STATE_CANCELLED */) return;
      if (status.state !== 2 /* JOB_STATE_DONE */) {
        throw new Error(status.error || 'DRC failed on the server');
      }
      break;
    }

    const result = await c.getDrcResult({ job: started.job });

    // Replay each diagnostic through the hook the worker path uses, so the
    // dialog, the marker list and the exclusion machinery see no difference.
    for (const d of result.diagnostics) {
      hooks.onViolation({
        // `errorCode` is what the tool builds its marker from
        // (`DRC_ITEM.Create(code)`), so it must be the server's own code. An
        // unrecognised code produces no marker, silently -- which is how the
        // first version of this file reported 0 violations for a board the
        // server had found 802 on.
        errorCode: d.errorCode,
        errorMessage: d.message,
        ids: d.items.map((i) => i.value),
        pos: { x: Number(d.position?.x ?? 0n), y: Number(d.position?.y ?? 0n) },
        layer: d.layer,
        ruleName: d.rule || null,
        path: null,
        // The severity the project gave the rule, and the key that excludes
        // this one finding -- both come from the server rather than being
        // guessed, because the server ran the check against the same rules.
        severity: d.severity || 'error',
        exclusionKey: d.exclusionKey,
      });
    }

    hooks.onProgress(1);
  } finally {
    // Always close: a leaked session holds a board until the LRU cap evicts it.
    await c.closeDocument({ session: opened.session }).catch(() => {});
  }
}

/**
 * Build a runner for an explicit endpoint.
 *
 * `installServerDrc` uses the build's own client; this exists so a test can
 * point at a server it started, without the module having to read the
 * environment at import time -- which is exactly the sort of hidden global that
 * makes a test pass for the wrong reason.
 */
export function createServerDrcRunner(baseUrl: string): DrcRemoteRunner | null {
  const c = createClient(
    EngineService,
    createConnectTransport({ baseUrl, useBinaryFormat: false }),
  );
  return (request, hooks) => runOnServer(request, hooks, c);
}

/**
 * Install the server DRC backend when this build has one.
 *
 * Called from the PCB editor's mount. A build with no `VITE_ENGINE_URL` (or no
 * same-origin engine) installs nothing, and DRC stays on a worker exactly as
 * before.
 */
export function installServerDrc(): boolean {
  if (!engineUrl) return false;
  setDrcRemoteRunner(runOnServer);
  return true;
}

/** Put DRC back on this tab's worker. */
export function uninstallServerDrc(): void {
  setDrcRemoteRunner(null);
}
