// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
/**
 * Whether this device should be given speculative work.
 *
 * Three signals, each answering a different question:
 *
 *   - **memory** — `navigator.deviceMemory` (GiB, capped at 8, absent on
 *     Safari). A handset reporting 2–4 GB is one where a two-megabyte editor
 *     chunk held in memory is a real cost, because the tab's whole budget is a
 *     few hundred megabytes.
 *   - **connection** — `saveData`, or an effective type of `2g`/`3g`. A warm
 *     that spends someone's data allowance is not a favour, and `save-data` is
 *     the explicit request not to.
 *   - **screen** — a coarse pointer on a narrow viewport, which is what the
 *     removed desktop gate used to key on, kept as one of several signals
 *     rather than the only one.
 *
 * Every probe is optional and every failure is "do not prefetch": the cost of
 * being wrong in that direction is a slightly slower first open, and the cost of
 * being wrong the other way is a crash on the device least able to take one.
 */

type NetworkInformation = {
  saveData?: boolean;
  effectiveType?: string;
};

export function shouldPrefetchEditors(): boolean {
  if (typeof navigator === 'undefined') return true;

  const nav = navigator as Navigator & {
    deviceMemory?: number;
    connection?: NetworkInformation;
  };

  // A device that says it has little memory means it.
  if (typeof nav.deviceMemory === 'number' && nav.deviceMemory <= 4) return false;

  const conn = nav.connection;
  if (conn) {
    if (conn.saveData === true) return false;
    const t = conn.effectiveType;
    if (t === 'slow-2g' || t === '2g' || t === '3g') return false;
  }

  // A fingerprint that costs nothing to read and needs no media query listener:
  // this is asked once, at idle, after the launcher has painted.
  try {
    if (window.matchMedia('(pointer: coarse)').matches && window.innerWidth <= 1024) return false;
  } catch {
    // No matchMedia: not a browser we know, so do not speculate.
    return false;
  }

  return true;
}
