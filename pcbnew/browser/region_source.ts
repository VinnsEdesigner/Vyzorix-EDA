// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * Where the render worker's board comes from: whole, or a skeleton plus a region.
 *
 * ### Why a registry
 *
 * `pcbnew` may not import `designer`, and the engine client lives there. So the
 * host asks a registry the way the frame asks `drcRemoteRunner()`: with nothing
 * installed it gets null and sends the whole board, exactly as before.
 *
 * ### Why the *host* fetches and not the worker
 *
 * The worker parses and draws; it has no network and no session. The host holds
 * both -- it built the session when it opened the board -- so it does the two
 * round trips and hands the worker plain text. That keeps the worker's change
 * to "parse this instead of that", which is the smallest change it could be.
 *
 * ### What a region must contain
 *
 * Everything on screen, **plus** the outline. `Edge.Cuts` is what gives a board
 * its shape and its `UpdateBoardOutline`; a region that missed the part of the
 * edge just off screen would leave the board with a hole where its border
 * should be. That is why the implementation always unions in a whole-board
 * edge query rather than trusting the viewport.
 */

import type { RegionItemText } from './region_board.js';

/** What the host needs to build a region-mode init. */
export interface RegionSource {
  /** The board's preamble, no items. */
  skeleton(): Promise<string>;
  /**
   * The items to draw.
   *
   * `bounds` is the board's whole extent in internal units, so an
   * implementation can union in the outline without a second query.
   */
  items(bounds: { x: number; y: number; w: number; h: number }): Promise<RegionItemText[]>;
}

let source: RegionSource | null = null;

/** Install the region source (the engine-backed one), or clear it. */
export function setRegionSource(aSource: RegionSource | null): void {
  source = aSource;
}

/** The installed source, or null when the whole board should be sent. */
export function regionSource(): RegionSource | null {
  return source;
}
