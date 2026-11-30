// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * Live electrical feedback during a drag: length, skew, via count and
 * impedance, from the same calculator the DRC uses.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { FRAME_T } from '@vyzorix/common/frame_type.js';
import { TOOL_MANAGER } from '@vyzorix/common/tool/tool_manager.js';
import type { ConstraintSet } from '@vyzorix/common/constraints/constraint_model.js';
import type { BOARD } from '@vyzorix/pcbnew/board.js';
import type { BOARD_ITEM_CONTAINER } from '@vyzorix/pcbnew/board_item_container.js';
import { loadBoardForDrc } from '@vyzorix/pcbnew/browser/drc_job.js';
import {
  netNamesOfBoard,
  constraintReportForBoard,
} from '@vyzorix/pcbnew/constraints/constraint_board.js';
import {
  LiveElectrical,
  type LiveFeedback,
} from '@vyzorix/pcbnew/constraints/live_electrical.js';
import { trackImpedance } from '@vyzorix/pcbnew/constraints/track_impedance.js';
import { PCB_BASE_EDIT_FRAME } from '@vyzorix/pcbnew/pcb_base_edit_frame.js';
import { PCBNEW_SETTINGS } from '@vyzorix/pcbnew/pcbnew_settings.js';
import {
  LENGTH_DELAY_DOMAIN_OPT,
  LENGTH_DELAY_LAYER_OPT,
} from '@vyzorix/pcbnew/length_delay_calculation/length_delay_calculation.js';
import { HeadlessDrag } from '@vyzorix/pcbnew/router/drag_headless.js';
import { PnsDesignSettingsFromBds } from '@vyzorix/pcbnew/router/pns_kicad_iface.js';

const BUCK = readFileSync(
  fileURLToPath(
    new URL('../../../../examples/buck-20v-to-9v-2a/buck-20v-to-9v-2a.kicad_pcb', import.meta.url),
  ),
  'utf8',
);

const MM = 1_000_000;

function board(aCopperLayers = 2): BOARD {
  const b = loadBoardForDrc({
    boardText: BUCK,
    boardPath: 'buck.kicad_pcb',
    boardUuid: '00000000-0000-0000-0000-000000000000',
    projectText: null,
    rulesText: null,
    rulesPath: '',
  });

  // Board Setup > Board Editor > Copper layers, exactly.
  if (aCopperLayers !== 2) b.GetDesignSettings().SetCopperLayerCount(aCopperLayers);

  return b;
}

function rule(
  aId: string,
  aName: string,
  aScope: ConstraintSet['rules'][number]['scope'],
  aValues: ConstraintSet['rules'][number]['values'],
  aMembers?: string[],
): ConstraintSet['rules'][number] {
  return {
    id: aId,
    name: aName,
    enabled: true,
    priority: 0,
    scope: aScope,
    values: aValues,
    source: 'user',
    ...(aMembers ? { members: aMembers } : {}),
  };
}

function set(...aRules: ConstraintSet['rules']): ConstraintSet {
  return { version: 1, rules: aRules };
}

/** The length of a net, calculated directly — the oracle the tracker is checked against. */
function directLength(aBoard: BOARD, aNet: string): number {
  const calc = aBoard.GetLengthCalculation();
  const items = [
    ...aBoard.Tracks().filter((t) => t.GetNetname() === aNet),
    ...aBoard.GetPads().filter((p) => p.GetNetname() === aNet),
  ].map((item) => calc.GetLengthCalculationItem(item));

  return calc.CalculateLengthDetails(
    items,
    { OptimiseVias: true, MergeTracks: true, OptimiseTracesInPads: true, InferViaInPad: false },
    null,
    null,
    LENGTH_DELAY_LAYER_OPT.NO_LAYER_DETAIL,
    LENGTH_DELAY_DOMAIN_OPT.WITH_DELAY_DETAIL,
  ).TotalLength();
}

/** The net with the most vias, for the via-count check. */
function netWithMostVias(aBoard: BOARD): string {
  const live = new LiveElectrical(aBoard, set());
  let best = '';
  let most = 0;

  for (const net of netNamesOfBoard(aBoard)) {
    live.begin([net]);
    const vias = live.feedback(net)?.viaCount ?? 0;

    if (vias > most) {
      most = vias;
      best = net;
    }
  }

  return best;
}

/** A PCB_EDIT_FRAME without the window, so a drag can commit. */
class TEST_PCB_EDIT_FRAME extends PCB_BASE_EDIT_FRAME {
  readonly settings = new PCBNEW_SETTINGS();

  constructor(aBoard: BOARD) {
    super(FRAME_T.FRAME_PCB_EDITOR);
    this.SetBoard(aBoard);
    this.m_toolManager = new TOOL_MANAGER();
    this.m_toolManager.SetEnvironment(aBoard, null, null, this.settings, this);
  }

  GetName(): string {
    return 'PcbFrame';
  }

  GetModel(): BOARD_ITEM_CONTAINER | null {
    return this.m_pcb;
  }

  GetPcbNewSettings(): PCBNEW_SETTINGS {
    return this.settings;
  }
}

describe('LiveElectrical', () => {
  it('reports the length the length calculator gives the same net', () => {
    const b = board();
    const live = new LiveElectrical(b, set());

    live.begin(['/VOUT']);

    const f = live.feedback('/VOUT')!;

    expect(f.length).toBeGreaterThan(0);
    expect(f.length).toBe(directLength(b, '/VOUT'));
    expect(f.violations).toEqual([]);
    expect(f.skew).toBe(0);
  });

  it('raises a length violation over the bound, naming the rule and the trace', () => {
    const b = board();
    const live = new LiveElectrical(
      b,
      set(rule('len', 'VOUT max', { kind: 'net', value: '/VOUT' }, { lengthMax: 10 })),
    );

    live.begin(['/VOUT']);

    const f = live.feedback('/VOUT')!;

    expect(f.length).toBeGreaterThan(10 * MM);
    expect(f.lengthMax).toBe(10 * MM);
    expect(f.deltaToTarget).toBe(f.length - 10 * MM);
    expect(f.violations).toHaveLength(1);

    const [v] = f.violations;
    expect(v!.kind).toBe('length');
    expect(v!.rule).toBe('VOUT max');
    expect(v!.ruleId).toBe('len');
    expect(v!.severity).toBe('error');
    expect(v!.message).toMatch(/Track length out of range/);
    expect(v!.message).toMatch(/VOUT max max length 10/);
    // The items are the ones a view colours.
    expect(v!.items.length).toBeGreaterThan(0);
  });

  it('says nothing when the bound is not crossed', () => {
    const b = board();
    const live = new LiveElectrical(
      b,
      set(rule('len', 'VOUT max', { kind: 'net', value: '/VOUT' }, { lengthMax: 500 })),
    );

    live.begin(['/VOUT']);

    const f = live.feedback('/VOUT')!;

    expect(f.violations).toEqual([]);
    expect(f.deltaToTarget).toBe(0);
  });

  it('counts vias and raises the via-count violation', () => {
    const b = board();
    const net = netWithMostVias(b);

    expect(net).not.toBe('');

    const live = new LiveElectrical(
      b,
      set(rule('vias', 'no vias', { kind: 'net', value: net }, { viaCountMax: 0 })),
    );

    live.begin([net]);

    const f = live.feedback(net)!;

    expect(f.viaCount).toBeGreaterThan(0);
    expect(f.violations).toHaveLength(1);
    expect(f.violations[0]!.kind).toBe('via_count');
    expect(f.violations[0]!.message).toMatch(/Too many or too few vias/);
  });

  it('measures skew against the match group’s longest member', () => {
    const b = board();
    const [a, c] = netNamesOfBoard(b);
    const group = { kind: 'match_group' as const, value: 'G' };
    const live = new LiveElectrical(
      b,
      set(rule('grp', 'pair', group, { skew: 0.01 }, [a!, c!])),
    );

    live.begin([a!, c!]);

    const fa = live.feedback(a!)!;
    const fc = live.feedback(c!)!;

    expect(fa.targetLength).toBe(Math.max(fa.length, fc.length));
    expect(fa.skew).toBe(fa.length - fa.targetLength!);
    expect(fc.skew).toBe(fc.length - fc.targetLength!);

    // Exactly one of the two is the longest, and only the shorter one can be skewed.
    const shorter = fa.length < fc.length ? fa : fc;

    expect(shorter.violations.some((v) => v.kind === 'skew')).toBe(true);
  });

  it('reports impedance against the target and never fails it', () => {
    const b = board(4);
    const live = new LiveElectrical(
      b,
      set(
        rule('z', 'VOUT 50R', { kind: 'net', value: '/VOUT' }, { targetImpedance: 50 }),
      ),
    );

    live.begin(['/VOUT']);

    const f = live.feedback('/VOUT')!;

    expect(f.impedance).toBeGreaterThan(0);
    expect(f.impedanceTarget).toBe(50);
    expect(f.impedanceDelta).toBeCloseTo(f.impedance! - 50, 6);
    expect(f.violations).toEqual([]);
  });

  it('recalculates only the net the preview touched, and not twice for the same geometry', () => {
    const [a, c] = netNamesOfBoard(board());
    const b = board();
    const live = new LiveElectrical(b, set());

    live.begin([a!, c!]);

    const afterBegin = live.calculationCount;

    expect(afterBegin).toBe(2);

    const segment = { a: { x: 20 * MM, y: 10 * MM }, b: { x: 25 * MM, y: 10 * MM }, layer: 'F.Cu' };

    live.setPreview(a!, [], [segment]);

    expect(live.calculationCount).toBe(afterBegin + 1);

    live.setPreview(a!, [], [{ ...segment }]);

    // Same geometry: the cached answer stands.
    expect(live.calculationCount).toBe(afterBegin + 1);

    // The other net was never touched.
    expect(live.feedback(c!)!.length).toBe(directLength(b, c!));
  });

  it('drifts by zero when a preview is dropped again', () => {
    const b = board();
    const live = new LiveElectrical(b, set());

    live.begin(['/VOUT']);
    live.setPreview('/VOUT', [], [
      { a: { x: 20 * MM, y: 10 * MM }, b: { x: 30 * MM, y: 20 * MM }, layer: 'F.Cu' },
    ]);
    live.resetPreview('/VOUT');

    expect(live.verify()).toEqual([{ net: '/VOUT', drift: 0 }]);
  });

  it('gives an inner layer an impedance on a four-layer board', () => {
    const b = board(4);
    const inner = b.GetLayerID('In1.Cu');
    const outer = b.GetLayerID('F.Cu');
    const width = Math.round(0.25 * MM);

    const zInner = trackImpedance(b, inner, width);
    const zOuter = trackImpedance(b, outer, width);

    expect(zInner).toBeGreaterThan(0);
    expect(zOuter).toBeGreaterThan(0);
    // A stripline is buried in dielectric and a microstrip is not: the numbers differ.
    expect(zInner).not.toBeCloseTo(zOuter!, 3);
  });
});

describe('HeadlessDrag with live feedback', () => {
  it('measures the drag preview, and the commit agrees with it', () => {
    const b = board();
    const frame = new TEST_PCB_EDIT_FRAME(b);
    const live = new LiveElectrical(b, set());

    live.begin(['/VOUT']);

    const baseline = live.feedback('/VOUT')!.length;
    const drag = new HeadlessDrag(b, {
      designSettings: PnsDesignSettingsFromBds(b.GetDesignSettings()),
      commitHost: frame,
    });

    // A /VOUT segment runs along y = 15.825 mm at x = 24 mm.
    const started = drag.start({ x: 24 * MM, y: Math.round(15.825 * MM) }, 'F.Cu');

    expect(started.ok).toBe(true);
    expect(started.net).toBe('/VOUT');

    let last = baseline;

    for (const dy of [1, 2, 3, 4, 5]) {
      drag.move({ x: 24 * MM, y: Math.round((15.825 + dy) * MM) });

      const preview = drag.preview();

      expect(preview.removed.length).toBeGreaterThan(0);
      expect(preview.segments.length).toBeGreaterThan(0);

      live.setPreview('/VOUT', preview.removed, preview.segments);

      const f = live.feedback('/VOUT')!;

      expect(f.length).toBeGreaterThan(last);
      last = f.length;
    }

    expect(drag.finish(true).ok).toBe(true);

    // The board now carries the preview: a fresh read must give the same length.
    const after = new LiveElectrical(b, set());
    after.begin(['/VOUT']);

    expect(after.feedback('/VOUT')!.length).toBe(last);
  });

  it('leaves the board alone when the drag is thrown away', () => {
    const b = board();
    const frame = new TEST_PCB_EDIT_FRAME(b);
    const drag = new HeadlessDrag(b, {
      designSettings: PnsDesignSettingsFromBds(b.GetDesignSettings()),
      commitHost: frame,
    });

    drag.start({ x: 24 * MM, y: Math.round(15.825 * MM) }, 'F.Cu');
    drag.move({ x: 24 * MM, y: 25 * MM });

    const applied = drag.finish(false);

    expect(applied.ok).toBe(false);
    expect(directLength(b, '/VOUT')).toBe(
      // The board is untouched, so this is the same number the DRC would report.
      ((): number => {
        const calc = b.GetLengthCalculation();
        const items = [
          ...b.Tracks().filter((t) => t.GetNetname() === '/VOUT'),
          ...b.GetPads().filter((p) => p.GetNetname() === '/VOUT'),
        ].map((item) => calc.GetLengthCalculationItem(item));

        return calc.CalculateLengthDetails(
          items,
          { OptimiseVias: true, MergeTracks: true, OptimiseTracesInPads: true, InferViaInPad: false },
          null,
          null,
          LENGTH_DELAY_LAYER_OPT.NO_LAYER_DETAIL,
          LENGTH_DELAY_DOMAIN_OPT.WITH_DELAY_DETAIL,
        ).TotalLength();
      })(),
    );
  });
});

describe('constraintReportForBoard', () => {
  it('still resolves the same values the live tracker reads', () => {
    const b = board();
    const theSet = set(
      rule('len', 'VOUT max', { kind: 'net', value: '/VOUT' }, { lengthMax: 42 }),
    );
    const row = constraintReportForBoard(b, theSet).find((r) => r.net === '/VOUT')!;
    const live = new LiveElectrical(b, theSet);

    live.begin(['/VOUT']);

    const f: LiveFeedback = live.feedback('/VOUT')!;

    expect(f.lengthMax).toBe(42 * MM);
    expect(row.values.lengthMax).toBe(42);
  });
});
