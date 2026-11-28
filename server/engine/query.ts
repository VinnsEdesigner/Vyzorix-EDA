// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * "Which pads are on SW?" — finding items by what they are.
 *
 * The engine could already answer "what is inside this rectangle" (`read_region`)
 * and "what is unconnected" (the ratsnest), but not "which pads carry net SW",
 * which is the question a caller actually has before it routes something. The
 * answer had to be eyeballed out of a region dump.
 *
 * Filters are ANDed and an empty filter matches everything of that type, so the
 * cost of a query is the walk over the items plus one predicate per item — the
 * same pass `itemsInRegion` makes, which is why this lives beside it rather than
 * growing a second index that could disagree with the board.
 */
import { KICAD_T } from '@vyzorix/core/typeinfo.js';
import { PCB_LAYER_ID } from '@vyzorix/common/layer_id.js';
import type { BOARD } from '@vyzorix/pcbnew/board.js';
import type { FOOTPRINT } from '@vyzorix/pcbnew/footprint.js';
import type { PAD } from '@vyzorix/pcbnew/pad.js';
import type { PCB_VIA } from '@vyzorix/pcbnew/pcb_track.js';

/** What one match is, in the caller's terms. */
export interface FoundItem {
  id: string;
  type: 'footprint' | 'pad' | 'track' | 'via' | 'zone' | 'graphic' | 'text';
  ref: string;
  pad: string;
  net: string;
  layer: string;
  x: number;
  y: number;
  width: number;
  drill: number;
  shape: string;
  size: string;
}

/** The filters, all optional, all ANDed. */
export interface ItemQuery {
  types: readonly string[];
  refs: readonly string[];
  pads: readonly string[];
  nets: readonly string[];
  layers: readonly string[];
  region: { x: number; y: number; w: number; h: number } | null;
  limit: number;
}

const empty = (aList: readonly string[]): boolean => aList.length === 0;

/** Case-sensitive, as KiCad names are; a caller that wants loose matching can ask again. */
const matches = (aValue: string, aFilter: readonly string[]): boolean =>
  empty(aFilter) || aFilter.includes(aValue);

/**
 * Does this type pass the `types` filter?
 *
 * Accepts both "pad" and "pads", because a caller writing a query should not
 * have to know which plural the schema chose.
 */
function wants(aType: string, aFilter: readonly string[]): boolean {
  if (empty(aFilter)) return true;
  const singular = aType.replace(/s$/, '');
  return aFilter.some((f) => {
    const want = f.toLowerCase();
    return want === aType || want === singular || want === `${aType}s`;
  });
}

function inRegion(aPoint: { x: number; y: number }, aRegion: ItemQuery['region']): boolean {
  if (!aRegion) return true;
  return (
    aPoint.x >= aRegion.x &&
    aPoint.y >= aRegion.y &&
    aPoint.x <= aRegion.x + aRegion.w &&
    aPoint.y <= aRegion.y + aRegion.h
  );
}

/** Millimetres with at most four decimals: a pad is read, not measured. */
const mm = (aIu: number): string => {
  const v = aIu / 1e6;
  return Number.isInteger(v) ? String(v) : v.toFixed(4).replace(/0+$/, '').replace(/\.$/, '');
};

function padSize(aPad: PAD): string {
  const size = aPad.GetSize();
  return `${mm(size.x)} x ${mm(size.y)}`;
}

export function queryItems(
  aBoard: BOARD,
  aQuery: ItemQuery,
): { items: FoundItem[]; total: number } {
  const items: FoundItem[] = [];

  const consider = (item: FoundItem): void => {
    if (!wants(item.type, aQuery.types)) return;
    if (!matches(item.ref, aQuery.refs)) return;
    if (aQuery.pads.length > 0 && !matches(item.pad, aQuery.pads)) return;
    if (!matches(item.net, aQuery.nets)) return;
    if (aQuery.layers.length > 0 && !matches(item.layer, aQuery.layers)) return;
    if (!inRegion({ x: item.x, y: item.y }, aQuery.region)) return;
    items.push(item);
  };

  for (const fp of aBoard.Footprints()) {
    const ref = fp.GetReference();
    const at = fp.GetPosition();
    consider({
      id: fp.m_Uuid,
      type: 'footprint',
      ref,
      pad: '',
      net: '',
      layer: fp.GetLayerName(),
      x: at.x,
      y: at.y,
      width: 0,
      drill: 0,
      shape: '',
      size: '',
    });

    for (const pad of fp.Pads()) {
      const position = pad.GetPosition();
      const drill = pad.GetDrillSize();
      consider({
        id: pad.m_Uuid,
        type: 'pad',
        ref,
        pad: pad.GetNumber(),
        net: pad.GetNetname(),
        layer: pad.GetLayerName(),
        x: position.x,
        y: position.y,
        width: 0,
        drill: Math.max(drill.x, drill.y),
        shape: String(pad.GetShape(pad.GetLayer() ?? PCB_LAYER_ID.F_Cu)).toLowerCase(),
        size: padSize(pad),
      });
    }
  }

  for (const track of aBoard.Tracks()) {
    const isVia = track.Type() === KICAD_T.PCB_VIA_T;
    const start = track.GetStart();
    const end = track.GetEnd();
    consider({
      id: track.m_Uuid,
      type: isVia ? 'via' : 'track',
      ref: '',
      pad: '',
      net: track.GetNetname(),
      layer: isVia ? 'all copper' : track.GetLayerName(),
      // A track spans two points; the midpoint is the one a caller can draw at.
      x: Math.round((start.x + end.x) / 2),
      y: Math.round((start.y + end.y) / 2),
      // A via's width does not vary by layer, but the accessor wants one and
      // asserts without it (`PCB_VIA::GetWidth called without a layer`).
      width: track.GetWidth(isVia ? PCB_LAYER_ID.F_Cu : undefined),
      drill: isVia ? (track as PCB_VIA).GetDrillValue() : 0,
      shape: isVia ? 'via' : 'segment',
      size: '',
    });
  }

  for (const zone of aBoard.Zones()) {
    const at = zone.GetPosition();
    consider({
      id: zone.m_Uuid,
      type: 'zone',
      ref: '',
      pad: '',
      net: zone.GetNetname(),
      layer: zone.GetLayerName(),
      x: at.x,
      y: at.y,
      width: 0,
      drill: 0,
      shape: '',
      size: '',
    });
  }

  for (const drawing of aBoard.Drawings()) {
    const at = drawing.GetPosition();
    const isText =
      drawing.Type() === KICAD_T.PCB_FP_TEXT_T || drawing.Type() === KICAD_T.PCB_TEXT_T;
    consider({
      id: drawing.m_Uuid,
      type: isText ? 'text' : 'graphic',
      ref: '',
      pad: '',
      net: '',
      layer: drawing.GetLayerName(),
      x: at.x,
      y: at.y,
      width: 0,
      drill: 0,
      shape: '',
      size: '',
    });
  }

  const total = items.length;
  const limited = aQuery.limit > 0 ? items.slice(0, aQuery.limit) : items;
  return { items: limited, total };
}

/** The shape name a pad reports, for a caller that prints it. */
export function footprintOf(aBoard: BOARD, aRef: string): FOOTPRINT | null {
  return aBoard.Footprints().find((f) => f.GetReference() === aRef) ?? null;
}
