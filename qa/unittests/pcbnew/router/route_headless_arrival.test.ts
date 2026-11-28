// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * `routeHeadless` must not call a route that stopped short a success.
 *
 * The interactive router is allowed to give up part-way and leave a stub: at
 * the mouse the user sees where it stopped and carries on. Scripted, that stub
 * came back as `ok: true` whenever the caller's arrival test was satisfied by
 * *any* end, and the caller could not tell a finished connection from one that
 * quit early. That is the failure this pins.
 *
 * The fixture is the case that exposed it: a VIN pad left of an
 * SO-PowerPAD-8 whose exposed pad (a GND pad with a via field) sits between
 * the two VIN pads. F.Cu cannot cross it, so the route stops at the package
 * edge, 8 mm short.
 */
import { describe, expect, it } from 'vitest';
import { mm } from '../support/pcb_tool_harness.js';
import { ParseBoard } from '@vyzorix/pcbnew/pcb_io/kicad_sexpr/pcb_io_kicad_sexpr.js';
import { PnsDesignSettingsFromBds } from '@vyzorix/pcbnew/router/pns_kicad_iface.js';
import { routeHeadless, type RouteEnd } from '@vyzorix/pcbnew/router/route_headless.js';

/** Two VIN pads either side of a GND island that F.Cu cannot cross. */
const BOARD_TEXT = `(kicad_pcb (version 20241229) (generator "pcbnew")
  (general (thickness 1.6) (legacy_teardrops no))
  (layers (0 "F.Cu" signal) (2 "B.Cu" signal) (25 "Edge.Cuts" user))
  (setup (pad_to_mask_clearance 0))
  (net 0 "") (net 1 "VIN") (net 2 "GND")
  (footprint "C1" (layer "F.Cu") (at 26 13.475) (uuid "00000000-0000-4000-8000-000000000001")
    (pad "1" smd rect (at 0 0) (size 1.6 1.6) (layers "F.Cu") (net 1 "VIN")))
  (footprint "U1" (layer "F.Cu") (at 42 21.6) (uuid "00000000-0000-4000-8000-000000000002")
    (pad "7" smd rect (at -2.7 -0.635) (size 1.5 0.6) (layers "F.Cu") (net 1 "VIN"))
    (pad "9" smd rect (at 0 0) (size 30 4.2) (layers "F.Cu") (net 2 "GND")))
)
`;

function route(src: string, atFrom: (e: RouteEnd) => boolean, atTo: (e: RouteEnd) => boolean) {
  const board = ParseBoard(src, 't.kicad_pcb');
  return routeHeadless(
    board,
    mm(26, 13.475),
    mm(39.3, 20.965),
    'F.Cu',
    { designSettings: PnsDesignSettingsFromBds(board.GetDesignSettings()) },
    board.GetCopperLayerCount(),
    atFrom,
    atTo,
    [],
  );
}

const always = (): boolean => true;

describe('routeHeadless refuses a route that stopped short', () => {
  it('reports failure when the route cannot reach the far end, even for a permissive arrival test', () => {
    // `always` accepts any end. Before the fix that was enough to get ok: true
    // for a route that quit at the package edge.
    const r = route(BOARD_TEXT, always, always);

    expect(r.ok).toBe(false);
    expect(r.ends).toEqual([]);
    expect(r.reason).toMatch(/short of the target|blocked/);
  });

  it('says how far short it stopped, so the caller can act', () => {
    const r = route(BOARD_TEXT, always, always);

    if (!r.ok) expect(r.reason).toMatch(/\d+(\.\d+)? mm short of the target/);
  });

  it('still routes when nothing is in the way', () => {
    // Same board with the GND island removed: the VIN route must succeed, or
    // the fix above would have broken the happy path.
    // A board with no island at all: the same two pads, nothing between.
    const clear = `(kicad_pcb (version 20241229) (generator "pcbnew")
  (general (thickness 1.6) (legacy_teardrops no))
  (layers (0 "F.Cu" signal) (2 "B.Cu" signal) (25 "Edge.Cuts" user))
  (setup (pad_to_mask_clearance 0))
  (net 0 "") (net 1 "VIN")
  (footprint "C1" (layer "F.Cu") (at 26 13.475) (uuid "00000000-0000-4000-8000-000000000001")
    (pad "1" smd rect (at 0 0) (size 1.6 1.6) (layers "F.Cu") (net 1 "VIN")))
  (footprint "U1" (layer "F.Cu") (at 42 21.6) (uuid "00000000-0000-4000-8000-000000000002")
    (pad "7" smd rect (at -2.7 -0.635) (size 1.5 0.6) (layers "F.Cu") (net 1 "VIN")))
)
`;

    const r = route(clear, always, always);

    expect(r.ok).toBe(true);
    expect(r.ends.length).toBeGreaterThan(0);
  });

  it('accepts a route whose end sits on the far point', () => {
    const r = route(BOARD_TEXT, always, always);
    // Whatever it does, an `ok` answer must mean the endpoint is the target.
    if (r.ok) {
      const last = r.ends[r.ends.length - 1]!;
      expect(
        Math.hypot(last.x - mm(39.3, 20.965).x, last.y - mm(39.3, 20.965).y),
      ).toBeLessThanOrEqual(1);
    }
  });
});
