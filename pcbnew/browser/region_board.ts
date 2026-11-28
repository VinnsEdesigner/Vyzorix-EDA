// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * Building a drawable board from a skeleton plus a region of items.
 *
 * ### Why this exists
 *
 * The renderer cannot move off the client -- the board is drawn by KiCad's own
 * OPENGL_GAL through `VIEW` and `PCB_PAINTER`, and there is no second renderer.
 * What *can* move is how much of the board the client holds: the whole thing on
 * a phone is 241 MB of heap, and mobile browsers kill a tab somewhere around
 * 200-300 MB.
 *
 * So the client holds a *skeleton* -- the board's layers, stackup, settings and
 * net table, with no items -- and the items that are actually on screen.
 * Measured on One-Air-Max: the skeleton is 2 787 bytes against 2.4 MB for the
 * full board, and a screenful is 37 items against 2 424.
 *
 * ### The order matters
 *
 * The skeleton must be parsed **first**, into the BOARD the items are added to.
 * A zone resolves its net through `parser.m_board` (`parseZONE` calls
 * `FindNet`), so parsing a zone before attaching a board is a null dereference
 * rather than an error. That is why this is one function and not two callers
 * each doing their own thing.
 *
 * ### What is deliberately not here
 *
 * No connectivity, no ratsnest, no zone refill. `DisplayBoard` does the view
 * work it always did; the ratsnest is removed by the worker anyway (the window
 * draws it), and the window now asks the server for it. Keeping that out of the
 * worker is what stops this file from needing the graph it exists to avoid
 * building.
 */

import type { BOARD } from '../board.js';
import { PCB_IO_KICAD_SEXPR_PARSER } from '../pcb_io/kicad_sexpr/pcb_io_kicad_sexpr_parser.js';
import type { BOARD_ITEM } from '../board_item.js';

/** One item's s-expression text, as `GetRegion` returns it. */
export interface RegionItemText {
  id: string;
  text: string;
}

/** What the skeleton parse produced, and what was added to it. */
export interface LoadedRegion {
  board: BOARD;
  /** Items the skeleton could not be parsed into, by id, for the caller to log. */
  failed: { id: string; error: string }[];
  /** Parsed and added, by id. */
  added: string[];
}

/**
 * Parse `aFileText` as the skeleton, then add every item in `aItems`.
 *
 * The file name and the board uuid are carried over from the request because a
 * board's own uuid is not in its file -- each BOARD makes one when it is
 * constructed -- and a violation or a marker names items by id relative to it.
 */
export function loadBoardFromSkeleton(
  aSkeletonText: string,
  aItems: readonly RegionItemText[],
  aFileName: string,
  aBoardUuid?: string,
): LoadedRegion {
  const board = new PCB_IO_KICAD_SEXPR_PARSER(aSkeletonText, aFileName).Parse() as BOARD;

  board.SetFileName(aFileName);
  if (aBoardUuid) board.m_Uuid = aBoardUuid;

  const failed: { id: string; error: string }[] = [];
  const added: string[] = [];

  for (const item of aItems) {
    // A parser per item: `Parse()` reads one top-level form, and reusing a
    // lexer across items would leave it mid-stream.
    const parser = new PCB_IO_KICAD_SEXPR_PARSER(item.text, aFileName);

    // The zone case: `parseZONE` resolves its net through the parser's board,
    // so it must be the one the item is being added to. Harmless for the other
    // item types, which never read it.
    (parser as unknown as { m_board: BOARD | null }).m_board = board;

    // And the version. A standalone item's text carries no `(version N)` header
    // -- that lives on the board -- so a fresh parser defaults to 0, which
    // every version-dependent branch reads as "ancient". Arcs were the visible
    // symptom: `parsePCB_SHAPE` treats `m_requiredVersion <= LEGACY_ARC_FORMATTING`
    // as the pre-2021 `(start) (end) (angle)` form, so a modern `(start) (mid)
    // (end)` arc failed with "Expecting 'end'" 79 times on one board.
    (parser as unknown as { m_requiredVersion: number }).m_requiredVersion =
      board.GetFileFormatVersionAtLoad();

    let parsed: BOARD_ITEM;
    try {
      parsed = parser.Parse() as BOARD_ITEM;
    } catch (e) {
      failed.push({ id: item.id, error: e instanceof Error ? e.message : String(e) });
      continue;
    }

    try {
      board.Add(parsed as never);
      added.push(item.id);
    } catch (e) {
      failed.push({ id: item.id, error: e instanceof Error ? e.message : String(e) });
    }
  }

  return { board, failed, added };
}

/**
 * Pull the item ids an error report can name.
 *
 * Exported because the caller logs what failed, and a board that draws with
 * silently missing items is the failure mode this whole feature has to avoid.
 */
export function describeRegionFailure(aLoad: LoadedRegion): string | null {
  if (aLoad.failed.length === 0) return null;
  const head = aLoad.failed
    .slice(0, 5)
    .map((f) => `${f.id}: ${f.error}`)
    .join('; ');
  return `${aLoad.failed.length} region item(s) failed to load: ${head}`;
}
