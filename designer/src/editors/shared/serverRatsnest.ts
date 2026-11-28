// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
/**
 * The ratsnest, from the engine, into the window's overlay.
 *
 * ### Why the window and not the worker
 *
 * The render worker has always removed its own ratsnest: the window draws the
 * overlay (ratsnest, previews, cursor) on top of the canvas the worker fills.
 * That split is unchanged. What changes is where the window's `RATSNEST_VIEW_ITEM`
 * gets its lines -- from the engine, when there is one, because a client holding
 * a region has no connectivity graph to derive them from.
 *
 * ### What is replaced and what is not
 *
 * Only the source. Colour-by-net, hidden nets, the curved-line preference and
 * the stroke width are all still the panel's, because they are drawn by the same
 * `RATSNEST_VIEW_ITEM` that has always drawn them.
 *
 * ### Failure is not fatal
 *
 * A ratsnest that cannot be fetched leaves the panel drawing its own -- which,
 * in region mode, is a partial graph and may be wrong, but is not worse than
 * drawing nothing. The fetch is retried on the next board change; a failed one
 * is logged once rather than on every pan.
 */

import type { RemoteDocument } from './engineClient.js';
import type { SUPPLIED_RATSNEST_LINE } from '@vyzorix/pcbnew/ratsnest/ratsnest_view_item.js';
import type { PCB_DRAW_PANEL_GAL } from '@vyzorix/pcbnew/pcb_draw_panel_gal.js';

let warned = false;

/**
 * Fetch the ratsnest for `bounds` and hand it to the panel.
 *
 * Returns true when the panel is now drawing supplied lines.
 */
export async function applyServerRatsnest(
  session: RemoteDocument,
  panel: PCB_DRAW_PANEL_GAL,
  bounds: { x: number; y: number; w: number; h: number },
): Promise<boolean> {
  const big = (n: number): bigint => BigInt(Math.round(n));

  try {
    const { lines } = await session.ratsnest(
      { x: big(bounds.x), y: big(bounds.y) },
      { x: big(bounds.w), y: big(bounds.h) },
    );

    const supplied: SUPPLIED_RATSNEST_LINE[] = lines.map((l) => ({
      a: { x: Number(l.start.x), y: Number(l.start.y) },
      b: { x: Number(l.end.x), y: Number(l.end.y) },
      netCode: l.netCode,
    }));

    // Zero is a legitimate answer -- a fully routed board has no ratsnest -- so
    // this sets an empty list rather than null: "there is nothing unconnected"
    // is different from "ask the connectivity graph".
    panel.SetSuppliedRatsnest(supplied);
    return true;
  } catch (e) {
    if (!warned) {
      warned = true;
      console.warn('ratsnest: the engine did not answer; the panel keeps its own', e);
    }
    return false;
  }
}

/** Put the panel back on its own connectivity graph. */
export function clearServerRatsnest(panel: PCB_DRAW_PANEL_GAL): void {
  panel.SetSuppliedRatsnest(null);
  warned = false;
}
