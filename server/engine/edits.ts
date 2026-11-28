// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * Edits that are more than "move this item": place, route, add a zone, fill.
 *
 * ### Why these live here and not in `ApplyEdits`
 *
 * The plain operations (move, delete, add a track, add a via) are one commit
 * each and the client can name them without help. These four are different:
 * routing solves a path, placing resolves a reference to a footprint, a zone
 * needs an outline built from points, and filling runs the zone filler. Each is
 * a small program, and each already exists -- in the editor's own AI bridge.
 *
 * Rather than a second implementation, this is the same logic moved where a
 * server can reach it. `routeHeadless` is the router the editor drives, and the
 * place/zone/fill code follows `ai/pcb_bridge.ts` step for step.
 *
 * ### Why the frame matters
 *
 * `routeHeadless` takes a *commit host*: the router fills a board, then the
 * caller commits it, so a route that does not arrive never touches the board.
 * The session's window-less frame is that host, which is the reason a server can
 * route at all.
 */

import { EDA_ANGLE } from '@vyzorix/kimath/src/geometry/eda_angle.js';
import { LSET } from '@vyzorix/common/lset.js';
import { PCB_LAYER_ID } from '@vyzorix/common/layer_id.js';
import { PnsMode, SCRIPTED_WALKAROUND_ITERATIONS } from '@vyzorix/pcbnew/router/pns_router.js';
import { routeHeadless } from '@vyzorix/pcbnew/router/route_headless.js';
import { PnsDesignSettingsFromBds } from '@vyzorix/pcbnew/router/pns_kicad_iface.js';
import { BOARD_COMMIT } from '@vyzorix/pcbnew/board_commit.js';
import { ZONE } from '@vyzorix/pcbnew/zone.js';
import { ZONE_FILLER } from '@vyzorix/pcbnew/zone_filler.js';
import type { BOARD } from '@vyzorix/pcbnew/board.js';
import type { FOOTPRINT } from '@vyzorix/pcbnew/footprint.js';
import type { PAD } from '@vyzorix/pcbnew/pad.js';
import type { Session } from './sessions.js';

/** A point in internal units. */
export interface IuPoint {
  x: number;
  y: number;
}

/** What a placement names. */
export interface Placement {
  /** The footprint's reference, e.g. "R1". */
  ref: string;
  x: number;
  y: number;
  /** Degrees, counter-clockwise. */
  rot?: number;
  /** Which side it belongs on. Omitted leaves the side alone. */
  side?: 'F' | 'B';
}

/** What one of these did. */
export interface EditOutcome {
  applied: number;
  /** Things that could not be done, in the caller's terms. */
  errors: string[];
  /** Observations worth showing but not errors (e.g. a route that took a detour). */
  notes: string[];
}

/**
 * Place footprints by reference.
 *
 * Follows `ai/pcb_bridge.ts`'s `place`: modify through the commit, flip when the
 * side is named and differs, set the position, then the orientation. Everything
 * lands as one undo step.
 */
export function placeFootprints(s: Session, placements: readonly Placement[]): EditOutcome {
  const out: EditOutcome = { applied: 0, errors: [], notes: [] };
  const board = s.board;

  const commit = new BOARD_COMMIT(s.frame);
  let touched = false;

  for (const p of placements) {
    const fp = board.Footprints().find((f) => referenceOf(f) === p.ref);
    if (!fp) {
      out.errors.push(`no footprint named ${p.ref}`);
      continue;
    }

    commit.Modify(fp);

    if (p.side) {
      const wantBack = p.side === 'B';
      if (wantBack !== fp.IsFlipped()) {
        fp.Flip(fp.GetPosition(), s.frame.GetPcbNewSettings().m_FlipDirection);
      }
    }

    fp.SetPosition({ x: p.x, y: p.y });

    if (p.rot !== undefined) fp.SetOrientation(new EDA_ANGLE(p.rot));

    out.applied++;
    touched = true;
  }

  if (touched) commit.Push('Place footprints');
  return out;
}

/**
 * A footprint's reference.
 *
 * `GetReference()` and not the Reference *field*: the field is a text object
 * whose contents follow the reference, and a footprint whose field has not been
 * refreshed yet would answer with a stale value.
 */
function referenceOf(aFootprint: FOOTPRINT): string {
  return aFootprint.GetReference();
}

/**
 * Route from one point to another on a layer.
 *
 * The router the editor uses, with the same session options and the same frame
 * as the commit host -- so a route that cannot reach its target leaves the board
 * untouched, exactly as it does in the editor.
 *
 * `atFrom`/`atTo` describe what is at each end: a pad on this layer counts as
 * arrived when the route ends inside it; anything else counts at the point
 * itself, within one micron.
 */
export function routeBetween(
  s: Session,
  from: IuPoint,
  to: IuPoint,
  layer: string,
  through: readonly IuPoint[] = [],
  width?: number,
): EditOutcome {
  const board = s.board;

  // The router reads its clearances from the netclass width, so a caller asking
  // for a 2 A run has to go in there: setting the width on the tracks
  // afterwards would leave the clearance check disagreeing with the copper.
  const netclass = board.GetDesignSettings().m_NetSettings.GetDefaultNetclass();
  const previousWidth = netclass.GetTrackWidth();
  if (width !== undefined && width > 0) netclass.SetTrackWidth(width);

  const arrivedAt = (at: IuPoint) => {
    const pad = findPadAt(board, at);
    return (end: { x: number; y: number; layer: string }): boolean => {
      if (pad)
        return pad.IsOnLayer(board.GetLayerID(end.layer)) && pad.HitTest({ x: end.x, y: end.y });
      return Math.hypot(end.x - at.x, end.y - at.y) < 1000;
    };
  };

  const r = routeHeadless(
    board,
    from,
    to,
    layer,
    {
      designSettings: PnsDesignSettingsFromBds(board.GetDesignSettings()),
      settings: s.frame.GetPcbNewSettings().m_PnsSettings ?? undefined,
      commitHost: s.frame,
    },
    board.GetCopperLayerCount(),
    arrivedAt(from),
    arrivedAt(to),
    through,
  );

  if (width !== undefined && width > 0) netclass.SetTrackWidth(previousWidth);

  return r.ok
    ? { applied: 1, errors: [], notes: [] }
    : { applied: 0, errors: [r.reason || 'the router could not reach the target'], notes: [] };
}

/** The pad under a point, if any. */
function findPadAt(aBoard: BOARD, aAt: IuPoint): PAD | null {
  for (const fp of aBoard.Footprints()) {
    for (const pad of fp.Pads()) {
      if (pad.HitTest({ x: aAt.x, y: aAt.y })) return pad;
    }
  }
  return null;
}

/** A zone to add: which net and layer, and the outline. */
export interface ZoneSpec {
  net: number;
  netName: string;
  layer: string;
  /** The outline, in order. At least three points. */
  points: readonly IuPoint[];
  clearance?: number;
  minThickness?: number;
  priority?: number;
}

/**
 * Add a filled-later zone from an outline.
 *
 * The outline is built with `Outline()`, which is the zone's own polygon --
 * the same call `ai/pcb_bridge.ts`'s `addZone` makes. Filling is a separate
 * operation because it is the expensive half and a caller may want to batch.
 */
export function addZone(s: Session, spec: ZoneSpec): EditOutcome {
  if (spec.points.length < 3) {
    return { applied: 0, errors: ['a zone outline needs at least three points'], notes: [] };
  }

  const board = s.board;
  const layerId = board.GetLayerID(spec.layer);
  if (layerId === PCB_LAYER_ID.UNDEFINED_LAYER) {
    return { applied: 0, errors: [`no layer named ${spec.layer}`], notes: [] };
  }

  const zone = new ZONE(board);
  zone.SetNetCode(spec.net, true);
  zone.SetLayer(layerId);

  if (spec.clearance !== undefined) zone.SetLocalClearance(spec.clearance);
  if (spec.minThickness !== undefined) zone.SetMinThickness(spec.minThickness);
  if (spec.priority !== undefined) zone.SetAssignedPriority(spec.priority);

  const outline = zone.Outline();
  outline.NewOutline();
  const [first, ...rest] = spec.points;
  outline.Append(first!.x, first!.y);
  for (const p of rest) outline.Append(p.x, p.y);

  zone.HatchBorder();

  const commit = new BOARD_COMMIT(s.frame);
  commit.Add(zone);
  commit.Push('Add zone');

  return {
    applied: 1,
    errors: [],
    notes: [`zone on ${spec.layer} with ${spec.points.length} points`],
  };
}

/**
 * Refill every zone on the board.
 *
 * Synchronous: the filler walks the board, which is seconds on a dense one, but
 * a caller asking for it is waiting for the result either way, and a job here
 * would be a second async surface for no gain.
 */
export function fillZones(s: Session): EditOutcome {
  const filler = s.frame.GetToolManager();
  if (!filler) return { applied: 0, errors: ['the session has no tool manager'], notes: [] };

  const zones = s.board.Zones();
  if (zones.length === 0) return { applied: 0, errors: [], notes: ['no zones to fill'] };

  const commit = new BOARD_COMMIT(s.frame);
  for (const z of zones) commit.Modify(z);

  try {
    // `ZONE_FILLER::Fill` over the board's zones, the same call ZONE_FILLER_TOOL
    // makes. The commit lands only when the pour succeeded.
    const ok = new ZONE_FILLER(s.board).Fill(s.board.Zones());
    if (!ok) {
      commit.Revert();
      return { applied: 0, errors: ['the zone filler reported failure'], notes: [] };
    }
    commit.Push('Fill zones');
    return { applied: zones.length, errors: [], notes: [`filled ${zones.length} zone(s)`] };
  } catch (e) {
    commit.Revert();
    return { applied: 0, errors: [e instanceof Error ? e.message : String(e)], notes: [] };
  }
}

/** Re-exported so the service does not import router types it does not name. */
export { PnsMode, SCRIPTED_WALKAROUND_ITERATIONS, LSET };
