// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * Where DRC runs: a worker in this tab, or the engine server.
 *
 * ### Why this is a registry and not a branch
 *
 * `pcbnew` may not import `designer` -- the dependency runs the other way -- so
 * the frame cannot reach the Connect client to ask it anything. What it can do
 * is ask a registry that the host fills in at startup, exactly as
 * `setFontProvider` and the injected face fetcher work in `font/outline_fonts.ts`.
 *
 * With nothing registered, `drcRemoteRunner()` returns null and the frame runs
 * the job on a worker, which is the behaviour every build before this file had.
 * A build with no server is therefore not a degraded mode: it is the same code
 * path, unchanged.
 *
 * ### Why the whole job moves, not just the engine call
 *
 * `DRC_JOB_REQUEST` is already the plain-data form of "everything the run
 * needs": the board text, the project, the custom rules, the netlist, the units.
 * The worker path proved it crosses a boundary intact. The server needs exactly
 * that and nothing else, so the same request is sent, and the same
 * `DRC_JOB_HOOKS` come back -- phase, progress and violations. The tool above
 * cannot tell which backend answered.
 */

import type { DRC_JOB_HOOKS, DRC_JOB_REQUEST } from './drc_job.js';

/** The signature the frame calls when a server is configured. */
export type DrcRemoteRunner = (request: DRC_JOB_REQUEST, hooks: DRC_JOB_HOOKS) => Promise<void>;

let remote: DrcRemoteRunner | null = null;

/**
 * Install the server-backed runner, or clear it.
 *
 * Called once by the host (`designer`) when the engine client exists. Passing
 * null restores the worker path, which is what a "run on this device" preference
 * would use.
 */
export function setDrcRemoteRunner(aRunner: DrcRemoteRunner | null): void {
  remote = aRunner;
}

/** The installed runner, or null when DRC should stay in this tab. */
export function drcRemoteRunner(): DrcRemoteRunner | null {
  return remote;
}
