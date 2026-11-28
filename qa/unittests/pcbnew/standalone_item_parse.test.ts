// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
/**
 * Parsing one board item on its own.
 *
 * A board file only ever carries a track or a zone inside `(kicad_pcb ...)`, so
 * the parser had no reason to accept one alone. A viewport-limited renderer
 * does: it holds a skeleton board and fills it from a region query, one item
 * text at a time. These tests pin that, and pin that the board reader still
 * works -- the dispatch was added to `Parse()` and shares its per-type parsers
 * with `parseBOARD`.
 */
import { describe, expect, it } from 'vitest';
import { BOARD } from '@vyzorix/pcbnew/board.js';
import { PCB_TRACK } from '@vyzorix/pcbnew/pcb_track.js';
import { PCB_VIA } from '@vyzorix/pcbnew/pcb_track.js';
import { FOOTPRINT } from '@vyzorix/pcbnew/footprint.js';
import { ZONE } from '@vyzorix/pcbnew/zone.js';
import { PCB_SHAPE } from '@vyzorix/pcbnew/pcb_shape.js';
import { PCB_IO_KICAD_SEXPR_PARSER } from '@vyzorix/pcbnew/pcb_io/kicad_sexpr/pcb_io_kicad_sexpr_parser.js';

const parse = (text: string): unknown =>
  new PCB_IO_KICAD_SEXPR_PARSER(text, 'item.kicad_pcb').Parse();

describe('standalone board item parsing', () => {
  it('parses a segment into a PCB_TRACK', () => {
    const item = parse(
      '(segment (start 10 10) (end 20 20) (width 0.25) (layer "F.Cu") (net 1) (uuid "aaaa1111-1111-1111-1111-111111111111"))',
    );
    expect(item).toBeInstanceOf(PCB_TRACK);
    expect((item as PCB_TRACK).GetWidth()).toBeGreaterThan(0);
  });

  it('parses a via', () => {
    const item = parse(
      '(via (at 10 10) (size 0.8) (drill 0.4) (layers "F.Cu" "B.Cu") (net 1) (uuid "bbbb1111-1111-1111-1111-111111111111"))',
    );
    expect(item).toBeInstanceOf(PCB_VIA);
  });

  it('parses a footprint with its pads', () => {
    const item =
      parse(`(footprint "Test:Thing" (layer "F.Cu") (uuid "cccc1111-1111-1111-1111-111111111111")
      (at 0 0)
      (property "Reference" "R1" (at 0 -1.5 0) (layer "F.SilkS") (uuid "22222222-1111-1111-1111-111111111111"))
      (pad "1" thru_hole circle (at 0 0) (size 1.7 1.7) (drill 0.9) (layers "*.Cu" "*.Mask") (net 1 "GND") (uuid "33333333-1111-1111-1111-111111111111")))`);
    expect(item).toBeInstanceOf(FOOTPRINT);
    expect((item as FOOTPRINT).Pads().length).toBe(1);
  });

  it('parses a graphic shape', () => {
    const item = parse(
      '(gr_line (start 0 0) (end 10 0) (stroke (width 0.1) (type solid)) (layer "Edge.Cuts") (uuid "dddd1111-1111-1111-1111-111111111111"))',
    );
    expect(item).toBeInstanceOf(PCB_SHAPE);
  });

  /**
   * A zone is the one item that cannot be parsed entirely alone: `parseZONE`
   * resolves its net through `p.m_board.FindNet`, so it needs a board to look
   * the net up in. That is fine for the skeleton path -- the client parses the
   * skeleton first and reuses that board -- but it is a constraint worth
   * pinning, because a caller that parsed zones without one would get a
   * null-dereference rather than an error.
   */
  it('parses a zone when given the board to resolve its net', () => {
    const board = new BOARD();
    board.BuildListOfNets();
    const text = `(zone (net 1) (net_name "GND") (layer "F.Cu") (uuid "eeee1111-1111-1111-1111-111111111111")
      (hatch edge 0.5) (connect_pads (clearance 0.2)) (min_thickness 0.25)
      (fill yes (thermal_gap 0.3)) (polygon (pts (xy 0 0) (xy 10 0) (xy 10 10) (xy 0 10))))`;
    const p = new PCB_IO_KICAD_SEXPR_PARSER(text, 'zone.kicad_pcb');
    (p as unknown as { m_board: BOARD }).m_board = board;
    const item = p.Parse();
    expect(item).toBeInstanceOf(ZONE);
  });

  it('still rejects something that is not a board item', () => {
    expect(() => parse('(kicad_sch (version 1))')).toThrow();
  });

  /**
   * The regression that matters: `Parse()` gained a dispatch table, and the
   * board reader uses the same per-type parsers. If the new cases shadowed
   * anything, a whole board would stop loading.
   */
  it('still parses a whole board', () => {
    const board = parse(
      `(kicad_pcb (version 20260206) (generator "test")
        (general (thickness 1.6))
        (paper "A4")
        (layers (0 "F.Cu" signal) (31 "B.Cu" signal))
        (net 0 "")
        (net 1 "GND")
        (segment (start 0 0) (end 10 0) (width 0.25) (layer "F.Cu") (net 1) (uuid "ffff1111-1111-1111-1111-111111111111"))
      )`,
    );
    expect(board).toBeInstanceOf(BOARD);
    expect((board as BOARD).Tracks().length).toBe(1);
  });
});
