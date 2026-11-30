// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * The interactive dragger without the mouse, for scripted drags.
 *
 * `ROUTER_TOOL::performDragging` (router_tool.cpp:2073-2219) in three calls
 * instead of a coroutine: `start` is `StartDragging`, `move` is the motion arm
 * (`router.move( m_endSnapPoint, m_endItem )`), `finish` is the left-click arm
 * (`fixRoute( …, aForceCommit )`) followed by the session's commit. Between
 * them the board is untouched — the dragger keeps its answer in a branch of the
 * node — which is why {@link HeadlessDrag.preview} exists: it is the only way to
 * read the geometry the drag is proposing.
 *
 * `preview()` returns the two halves a length calculation needs: the board
 * items the branch overrode (the originals, via `PnsItem.parent()`) and the
 * segments standing in for them. The caller substitutes one for the other.
 */
import type { Vec2 } from '@vyzorix/kimath/src/math/vector2.js';
import type { BOARD } from '../board.js';
import type { BOARD_CONNECTED_ITEM } from '../board_connected_item.js';
import { boardLayerFromPnsLayer } from './pns_kicad_iface.js';
import { PnsDragMode } from './pns_drag_algo.js';
import { PnsKind } from './pns_item.js';
import { PnsSession, type PnsSessionOptions } from './router_tool.js';

/** What the drag currently proposes, in board terms. */
export interface DragPreview {
  /** The board items the branch overrode. */
  removed: BOARD_CONNECTED_ITEM[];
  /** The segments standing in for them. */
  segments: {
    a: { x: number; y: number };
    b: { x: number; y: number };
    /** The board layer's name, e.g. "F.Cu" (boardLayerFromPnsLayer's answer). */
    layer: string;
  }[];
  /** True when the dragger is in force-mark-obstacles mode: it is only highlighting. */
  colliding: boolean;
}

const EMPTY: DragPreview = { removed: [], segments: [], colliding: false };

export interface DragStartResult {
  ok: boolean;
  reason: string;
  /** The dragged item's net, empty when the drag could not start. */
  net: string;
}

/** `ROUTER::StartDragging` / `Move` / `FixRoute`, one drag at a time. */
export class HeadlessDrag {
  private session: PnsSession | null = null;
  private net = '';
  private lastPoint: Vec2 = { x: 0, y: 0 };
  private lastLayer = '';

  constructor(
    private readonly board: BOARD,
    private readonly options: PnsSessionOptions = {},
  ) {}

  /** Whether a drag is in progress. */
  get active(): boolean {
    return this.session !== null;
  }

  /** `ROUTER_TOOL::performDragging`: pick the item at `aAt` and start dragging it. */
  start(aAt: Vec2, aLayer: string): DragStartResult {
    this.abort();

    const session = new PnsSession(this.board, { ...this.options, view: null });
    const pnsLayer = session.pnsLayer(aLayer);
    const item = session.pick(aAt, pnsLayer);

    if (!item) {
      session.dispose();

      return { ok: false, reason: 'nothing to drag at that point', net: '' };
    }

    if (!session.pnsRouter.startDraggingItem(aAt, item, PnsDragMode.DM_ANY)) {
      const reason = session.pnsRouter.failureReason() || 'the drag could not start';
      session.dispose();

      return { ok: false, reason, net: '' };
    }

    this.session = session;
    this.net = this.netNameOf(item);
    this.lastPoint = aAt;
    this.lastLayer = aLayer;

    return { ok: true, reason: '', net: this.net };
  }

  /** `router.move( aEndSnapPoint, aEndItem )` — the motion arm. */
  move(aAt: Vec2): boolean {
    if (!this.session) return false;

    this.lastPoint = aAt;

    return this.session.pnsRouter.move(aAt, null);
  }

  /** The drag's current proposal, or nothing when no drag is running. */
  preview(): DragPreview {
    if (!this.session) return EMPTY;

    const dragger = this.session.pnsRouter.getDragger();

    if (!dragger) return EMPTY;

    const removed: BOARD_CONNECTED_ITEM[] = [];

    for (const item of dragger.currentNode()?.getUpdatedItems().removed ?? []) {
      const parent = item.parent() as BOARD_CONNECTED_ITEM | null;

      if (parent && !removed.includes(parent)) removed.push(parent);
    }

    const copper = this.board.GetCopperLayerCount();
    const segments: DragPreview['segments'] = [];

    for (const item of dragger.traces().items()) {
      if (item.kind() === PnsKind.LINE_T) {
        const line = item as unknown as {
          cLine(): { pointCount(): number; cPoint(i: number): Vec2 };
          layers(): { start(): number };
        };
        const chain = line.cLine();
        const layer = boardLayerFromPnsLayer(line.layers().start(), copper);

        for (let i = 0; i + 1 < chain.pointCount(); i++) {
          const a = chain.cPoint(i);
          const b = chain.cPoint(i + 1);
          segments.push({ a: { x: a.x, y: a.y }, b: { x: b.x, y: b.y }, layer });
        }
      } else if (item.kind() === PnsKind.SEGMENT_T) {
        const segment = item as unknown as {
          seg(): { a: Vec2; b: Vec2 };
          layers(): { start(): number };
        };
        const seg = segment.seg();

        segments.push({
          a: { x: seg.a.x, y: seg.a.y },
          b: { x: seg.b.x, y: seg.b.y },
          layer: boardLayerFromPnsLayer(segment.layers().start(), copper),
        });
      }
    }

    const status = { value: false };
    const colliding = dragger.getForceMarkObstaclesMode(status) && !status.value;

    return { removed, segments, colliding };
  }

  /**
   * `router.fixRoute( …, aForceFinish, aForceCommit )` and then the session's
   * commit. `aCommit` false throws the drag away (the Escape key).
   */
  finish(aCommit: boolean): { ok: boolean; applied: number } {
    if (!this.session) return { ok: false, applied: 0 };

    const session = this.session;

    try {
      if (!aCommit) return { ok: false, applied: 0 };

      const fixed = session.pnsRouter.fixRoute(this.lastPoint, null, true, true);

      if (!fixed) return { ok: false, applied: 0 };

      session.commit();

      return { ok: true, applied: session.addedItems().length };
    } finally {
      session.dispose();
      this.session = null;
      this.net = '';
    }
  }

  /** Throw the drag away and free the router. */
  abort(): void {
    const session = this.session;

    this.session = null;
    this.net = '';

    if (!session) return;

    try {
      session.pnsRouter.stopRouting();
    } finally {
      session.dispose();
    }
  }

  /** The net of the item the drag started on. */
  get draggedNet(): string {
    return this.net;
  }

  private netNameOf(aItem: { net(): unknown }): string {
    const net = aItem.net() as { GetNetname?: () => string } | null;

    return net?.GetNetname?.() ?? '';
  }
}
