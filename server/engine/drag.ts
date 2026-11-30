// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * Live electrical feedback over a headless drag: the engine half of the
 * extension contract's target 3.
 *
 * A drag is three calls — `StartDrag`, `DragTo` (once per motion event),
 * `FinishDrag` — because that is what the interactive tool does: the router
 * keeps the drag in a branch of its node and the board is only written on
 * release. Each `DragTo` reads the branch's proposal (`HeadlessDrag.preview`)
 * and hands it to `LiveElectrical`, which substitutes it for the board items it
 * replaced and recalculates *only the dragged net*.
 *
 * The feedback is per drag event, so the cost that matters is the cost of one
 * `DragTo`: one length calculation over the dragged net's items, plus a cached
 * impedance. `FinishDrag` re-reads the board after the commit and reports the
 * difference from the last preview — a nonzero `drift` would mean the preview
 * and the board disagree, which is the one thing the incremental path must
 * never do.
 */
import {
  LiveElectrical,
  type LiveFeedback,
} from '@vyzorix/pcbnew/constraints/live_electrical.js';
import { groupsByNet } from '@vyzorix/pcbnew/constraints/constraint_board.js';
import { PnsDesignSettingsFromBds } from '@vyzorix/pcbnew/router/pns_kicad_iface.js';
import { HeadlessDrag } from '@vyzorix/pcbnew/router/drag_headless.js';
import type { Session } from './sessions.js';

export interface IuPoint {
  x: number;
  y: number;
}

/** One running drag, with the tracker that follows it. */
export interface SessionDrag {
  drag: HeadlessDrag;
  live: LiveElectrical;
  net: string;
  /** The dragged net and every member of its match groups. */
  nets: string[];
  /** The last preview's length for the dragged net, for the drift check. */
  lastLength: number;
}

export interface StartDragResult {
  ok: boolean;
  reason: string;
  net: string;
  feedback: LiveFeedback | null;
}

export interface DragToResult {
  ok: boolean;
  colliding: boolean;
  feedback: LiveFeedback | null;
}

export interface FinishDragResult {
  ok: boolean;
  applied: number;
  feedback: LiveFeedback | null;
  drift: number;
}

/** The nets a drag must follow: the dragged net, and its match group's members. */
export function netsToTrack(aSet: Session['constraintSet'], aNet: string): string[] {
  const nets = new Set<string>([aNet]);

  if (!aSet) return [...nets];

  for (const group of groupsByNet(aSet).get(aNet) ?? []) {
    for (const rule of aSet.rules) {
      if (rule.scope.kind !== 'match_group' || rule.scope.value !== group) continue;

      for (const member of rule.members ?? []) nets.add(member);
    }
  }

  return [...nets];
}

/** `ROUTER_TOOL::performDragging`'s start: pick the item and begin the tracker. */
export function startDrag(s: Session, aAt: IuPoint, aLayer: string): StartDragResult {
  if (s.drag) finishDrag(s, false);

  const drag = new HeadlessDrag(s.board, {
    designSettings: PnsDesignSettingsFromBds(s.board.GetDesignSettings()),
    settings: s.frame.GetPcbNewSettings().m_PnsSettings ?? undefined,
    commitHost: s.frame,
  });

  const started = drag.start(aAt, aLayer);

  if (!started.ok) return { ok: false, reason: started.reason, net: '', feedback: null };

  const live = new LiveElectrical(s.board, s.constraintSet ?? { version: 1, rules: [] });
  const nets = netsToTrack(s.constraintSet, started.net);

  live.begin(nets);

  s.drag = { drag, live, net: started.net, nets, lastLength: 0 };

  const feedback = live.feedback(started.net);

  s.drag.lastLength = feedback?.length ?? 0;

  return { ok: true, reason: '', net: started.net, feedback };
}

/** One motion event: move the drag and re-read the dragged net. */
export function dragTo(s: Session, aAt: IuPoint): DragToResult {
  const d = s.drag;

  if (!d) return { ok: false, colliding: false, feedback: null };

  const ok = d.drag.move(aAt);
  const preview = d.drag.preview();

  d.live.setPreview(d.net, preview.removed, preview.segments);

  const feedback = d.live.feedback(d.net);

  d.lastLength = feedback?.length ?? d.lastLength;

  return { ok, colliding: preview.colliding, feedback };
}

/** The release (or the escape): commit, or throw the drag away. */
export function finishDrag(s: Session, aCommit: boolean): FinishDragResult {
  const d = s.drag;

  if (!d) return { ok: false, applied: 0, feedback: null, drift: 0 };

  s.drag = null;

  if (!aCommit) {
    d.drag.finish(false);

    return { ok: false, applied: 0, feedback: d.live.feedback(d.net), drift: 0 };
  }

  const lastPreview = d.lastLength;
  const finished = d.drag.finish(true);

  // The board now carries what the preview proposed: read it back and compare.
  const live = new LiveElectrical(s.board, s.constraintSet ?? { version: 1, rules: [] });
  live.begin(d.nets);

  const feedback = live.feedback(d.net);

  return {
    ok: finished.ok,
    applied: finished.applied,
    feedback,
    drift: (feedback?.length ?? 0) - lastPreview,
  };
}
