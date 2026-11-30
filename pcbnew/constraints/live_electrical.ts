// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * Live electrical feedback: length, skew, via count and impedance of a net while
 * it is being dragged.
 *
 * Stock KiCad checks *clearance* live in push-and-shove and never checks the
 * *electrical* constraints live — the length, skew and via-count providers run
 * only in a full DRC pass (`drc_test_provider_matched_length.cpp`), and the
 * impedance has no DRC check at all. This is the missing half (extension
 * contract, target 3).
 *
 * ## What is measured, and by whom
 *
 * The numbers come from `BOARD::GetLengthCalculation()`, the same
 * `LENGTH_DELAY_CALCULATION` the matched-length DRC provider uses, with that
 * provider's own optimisations (`drc_test_provider_matched_length.cpp`:641-646:
 * optimise vias, merge tracks, optimise traces in pads). The live number and the
 * DRC number therefore cannot disagree about what a length *is*; the only
 * difference is *when* it is measured.
 *
 * ## What "incremental and cached" means here
 *
 * The unit of work is a **net**, not the board. `begin()` walks the board once
 * and caches, per tracked net, its item list and its calculated statistics. A
 * drag event then calls {@link setPreview} for the one net whose geometry
 * changed; every other net keeps its cached answer, and nothing re-evaluates a
 * DRC rule. A net whose geometry did not change is not recalculated at all
 * ({@link setPreview} returns early on an unchanged fingerprint), and the
 * impedance — which a drag cannot change, because it is a function of width,
 * layer and stackup — is calculated once at `begin` and cached.
 *
 * The drag preview itself is not on the board yet (the router keeps it in a
 * branch of its node and commits on release), so the preview segments are
 * passed in as {@link LiveSegment}s and substituted for the board items the
 * drag replaced.
 *
 * ## Impedance is reported, never failed
 *
 * KiCad 10 has no impedance constraint: `DRC_CONSTRAINT_T` (`drc_rule.h`) has
 * no impedance entry and a tuning profile carries only `m_TargetImpedance`
 * (`include/project/tuning_profiles.h:155`) with no tolerance to compare
 * against. So the feedback reports the calculated Z0, the target and the
 * difference, and raises no violation — a tolerance invented here would be a
 * local literal, which `AGENTS.md` forbids. The other three do have a real DRC
 * code, and their messages are built by the ported `DRC_ITEM` so they read
 * exactly as a DRC report would.
 */
import { messageTextFromValue, pcbIUScale } from '@vyzorix/common/eda_units.js';
import {
  resolveConstraint,
  type ConstraintSet,
  type ConstraintValues,
} from '@vyzorix/common/constraints/constraint_model.js';
import {
  RPT_SEVERITY_ERROR,
  RPT_SEVERITY_IGNORE,
  RPT_SEVERITY_WARNING,
  type Severity,
} from '@vyzorix/common/reporter.js';
import type { PCB_LAYER_ID } from '@vyzorix/common/layer_id.js';
import { SHAPE_LINE_CHAIN } from '@vyzorix/kimath/src/geometry/shape_line_chain.js';
import type { BOARD } from '../board.js';
import type { BOARD_CONNECTED_ITEM } from '../board_connected_item.js';
import { DRC_ITEM, PCB_DRC_CODE } from '../drc/drc_item.js';
import {
  LENGTH_DELAY_CALCULATION,
  LENGTH_DELAY_DOMAIN_OPT,
  LENGTH_DELAY_LAYER_OPT,
  type LENGTH_DELAY_STATS,
  type PATH_OPTIMISATIONS,
} from '../length_delay_calculation/length_delay_calculation.js';
import {
  LENGTH_DELAY_CALCULATION_ITEM,
  LENGTH_DELAY_CALCULATION_ITEM_TYPE,
} from '../length_delay_calculation/length_delay_calculation_item.js';
import { groupsByNet } from './constraint_board.js';
import { trackImpedance } from './track_impedance.js';

/** One segment of the router's preview, substituted for the board items it replaced. */
export interface LiveSegment {
  a: { x: number; y: number };
  b: { x: number; y: number };
  /** The board layer's name, e.g. "F.Cu" (boardLayerFromPnsLayer's answer). */
  layer: string;
}

export type LiveViolationKind = 'length' | 'skew' | 'via_count';

export interface LiveViolation {
  kind: LiveViolationKind;
  /** The rule that supplied the value (`ConstraintRule.name`). */
  rule: string;
  /** Its id, so a view can find the rule again. */
  ruleId: string;
  /** The sentence a DRC run prints for the same violation. */
  message: string;
  severity: 'error' | 'warning' | 'ignore';
  /** The uuids of the net's items: what a view colours. */
  items: string[];
}

/** One net, as the drag currently stands. */
export interface LiveFeedback {
  net: string;
  netclass: string;
  /** Track + via + pad-to-die, IU. */
  length: number;
  /** The same, in time (the calculator's delay units). */
  delay: number;
  viaCount: number;
  lengthMin?: number;
  lengthMax?: number;
  /** Signed distance to the nearest bound: > 0 over the max, < 0 under the min, 0 inside. */
  deltaToTarget: number;
  /** The match group's longest member's length, when the net is in one. */
  targetLength?: number;
  /** `length - targetLength` (0 for the longest member). */
  skew: number;
  skewMax?: number;
  impedance?: number;
  impedanceTarget?: number;
  impedanceDelta?: number;
  violations: LiveViolation[];
}

/** `drc_test_provider_matched_length.cpp:641-646`. */
const LENGTH_OPTS: PATH_OPTIMISATIONS = {
  OptimiseVias: true,
  MergeTracks: true,
  OptimiseTracesInPads: true,
  InferViaInPad: false,
};

interface TrackedNet {
  net: string;
  netclass: string;
  values: ConstraintValues;
  sources: Partial<Record<keyof ConstraintValues, string>>;
  boardItems: BOARD_CONNECTED_ITEM[];
  items: LENGTH_DELAY_CALCULATION_ITEM[];
  fingerprint: string;
  stats: LENGTH_DELAY_STATS;
  impedance: number | undefined;
}

const toIU = (aMm: number): number => pcbIUScale.mmToIU(aMm);

/** The text `DRC_ITEM` would carry, in millimetres (there is no frame here to ask for units). */
function distanceText(aIU: number): string {
  return messageTextFromValue(pcbIUScale, 'mm', aIU, true, 'distance');
}

function severityName(aSeverity: Severity): 'error' | 'warning' | 'ignore' {
  if (aSeverity === RPT_SEVERITY_ERROR) return 'error';
  if (aSeverity === RPT_SEVERITY_WARNING) return 'warning';
  if (aSeverity === RPT_SEVERITY_IGNORE) return 'ignore';

  return 'error';
}

/** A key that changes when an item's electrical geometry does. */
function itemKey(aItem: LENGTH_DELAY_CALCULATION_ITEM): string {
  switch (aItem.Type()) {
    case LENGTH_DELAY_CALCULATION_ITEM_TYPE.LINE: {
      const line = aItem.GetLine();
      const pts: string[] = [];

      for (let i = 0; i < line.PointCount(); i++) {
        const p = line.CPoint(i);
        pts.push(`${p.x},${p.y}`);
      }

      return `L:${aItem.GetStartLayer()}:${pts.join(';')}`;
    }
    case LENGTH_DELAY_CALCULATION_ITEM_TYPE.VIA: {
      const via = aItem.GetVia();
      return `V:${via?.GetPosition().x},${via?.GetPosition().y}:${aItem.GetStartLayer()}:${aItem.GetEndLayer()}`;
    }
    case LENGTH_DELAY_CALCULATION_ITEM_TYPE.PAD: {
      const pad = aItem.GetPad();
      return `P:${pad?.GetPosition().x},${pad?.GetPosition().y}:${pad?.GetPadToDieLength()}`;
    }
    default:
      return 'U';
  }
}

function fingerprintOf(aItems: readonly LENGTH_DELAY_CALCULATION_ITEM[]): string {
  return aItems.map(itemKey).join('|');
}

/**
 * The live electrical state of the nets a drag can touch.
 *
 * One instance lives as long as one drag (or one interactive session); `begin`
 * is the only board walk, and `setPreview` is the only per-event work.
 */
export class LiveElectrical {
  private readonly tracked = new Map<string, TrackedNet>();
  private readonly groups: Map<string, string[]>;
  /** Rule id → its name, so a violation names the rule the way the panel shows it. */
  private readonly ruleNames = new Map<string, string>();
  /** The impedance is a function of (layer, width), not of the drag: cached. */
  private readonly impedanceCache = new Map<string, number | null>();
  /** How many times a net's statistics were calculated; the tests read it. */
  private calculations = 0;

  constructor(
    private readonly board: BOARD,
    private readonly set: ConstraintSet,
  ) {
    this.groups = groupsByNet(set);

    for (const rule of set.rules) this.ruleNames.set(rule.id, rule.name);
  }

  /** The name of the rule that supplied a field, or the net when no rule did. */
  private ruleName(aTracked: TrackedNet, aField: keyof ConstraintValues): string {
    const id = aTracked.sources[aField];

    return id === undefined ? aTracked.net : (this.ruleNames.get(id) ?? id);
  }

  /** The nets this tracker follows. */
  get nets(): readonly string[] {
    return [...this.tracked.keys()];
  }

  /** How many net statistics calculations have run since `begin`. */
  get calculationCount(): number {
    return this.calculations;
  }

  /** Cache every tracked net's board items and statistics. The one board walk. */
  begin(aNets: readonly string[]): void {
    this.tracked.clear();
    this.calculations = 0;

    const netInfo = this.board.GetNetInfo();

    for (const net of aNets) {
      const info = netInfo.GetNetItem(net);

      if (!info || info.GetNetCode() === 0) continue;

      const netclass = this.board.GetDesignSettings().m_NetSettings.GetEffectiveNetClass(net);
      const resolved = resolveConstraint(this.set, {
        net,
        netclass: netclass.GetName(),
        matchGroups: this.groups.get(net) ?? [],
      });

      const boardItems = this.itemsOfNet(info.GetNetCode());
      const items = this.lengthItemsOf(boardItems);

      this.tracked.set(net, {
        net,
        netclass: netclass.GetName(),
        values: resolved.values,
        sources: resolved.sources,
        boardItems,
        items,
        fingerprint: fingerprintOf(items),
        stats: this.calculate(items),
        impedance: this.impedanceOf(boardItems, resolved.values.targetImpedance),
      });
    }
  }

  /**
   * Substitute the drag's preview for the board items it replaced.
   *
   * `aDrop` are the board items the router has taken over (its node's override
   * set, mapped back through `PnsItem.parent()`); `aAdd` are the preview
   * segments. A net whose geometry did not change is not recalculated.
   */
  setPreview(
    aNet: string,
    aDrop: readonly BOARD_CONNECTED_ITEM[],
    aAdd: readonly LiveSegment[],
  ): void {
    const t = this.tracked.get(aNet);

    if (!t) return;

    const kept = t.boardItems.filter((item) => !aDrop.includes(item));
    const items = [...this.lengthItemsOf(kept), ...this.previewItems(aNet, aAdd)];
    const fingerprint = fingerprintOf(items);

    if (fingerprint === t.fingerprint) return;

    t.items = items;
    t.fingerprint = fingerprint;
    t.stats = this.calculate(items);
  }

  /** Drop the preview: the net is back to its board geometry. */
  resetPreview(aNet: string): void {
    const t = this.tracked.get(aNet);

    if (!t) return;

    const items = this.lengthItemsOf(t.boardItems);
    const fingerprint = fingerprintOf(items);

    if (fingerprint === t.fingerprint) return;

    t.items = items;
    t.fingerprint = fingerprint;
    t.stats = this.calculate(items);
  }

  /** One net's feedback, evaluated against the values the set resolved for it. */
  feedback(aNet: string): LiveFeedback | null {
    const t = this.tracked.get(aNet);

    if (!t) return null;

    const length = t.stats.TotalLength();
    const viaCount = t.stats.NumVias;
    const { lengthMin, lengthMax, skew: skewMax, viaCountMax, targetImpedance } = t.values;

    const lengthMinIU = lengthMin === undefined ? undefined : toIU(lengthMin);
    const lengthMaxIU = lengthMax === undefined ? undefined : toIU(lengthMax);
    const skewMaxIU = skewMax === undefined ? undefined : toIU(skewMax);

    // The match group's target is its longest member (`drc_test_provider_matched_length.cpp`,
    // `checkSkews`: `maxLength` over the group, then `skew = total - maxLength`).
    const groupNames = new Set(this.groups.get(aNet) ?? []);
    const members = [...this.tracked.values()].filter((n) =>
      (this.groups.get(n.net) ?? []).some((group) => groupNames.has(group)),
    );
    const groupNets = members.length > 0 ? members : [t];
    let targetLength = 0;

    for (const member of groupNets) {
      const l = member.stats.TotalLength();
      if (l > targetLength) targetLength = l;
    }

    const skew = groupNets.length > 1 ? length - targetLength : 0;
    const violations: LiveViolation[] = [];
    const items = t.boardItems.map((item) => item.m_Uuid);

    if (lengthMaxIU !== undefined && length > lengthMaxIU) {
      violations.push(
        this.violation(
          'length',
          t,
          PCB_DRC_CODE.DRCE_LENGTH_OUT_OF_RANGE,
          `(${this.ruleName(t, 'lengthMax')} max length ${distanceText(lengthMaxIU)}; actual ${distanceText(length)})`,
          items,
        ),
      );
    } else if (lengthMinIU !== undefined && length < lengthMinIU) {
      violations.push(
        this.violation(
          'length',
          t,
          PCB_DRC_CODE.DRCE_LENGTH_OUT_OF_RANGE,
          `(${this.ruleName(t, 'lengthMin')} min length ${distanceText(lengthMinIU)}; actual ${distanceText(length)})`,
          items,
        ),
      );
    }

    if (skewMaxIU !== undefined && Math.abs(skew) > skewMaxIU) {
      violations.push(
        this.violation(
          'skew',
          t,
          PCB_DRC_CODE.DRCE_SKEW_OUT_OF_RANGE,
          `(${this.ruleName(t, 'skew')} max skew ${distanceText(skewMaxIU)}; actual ${distanceText(skew)}; target net length ${distanceText(targetLength)})`,
          items,
        ),
      );
    }

    if (viaCountMax !== undefined && viaCount > viaCountMax) {
      violations.push(
        this.violation(
          'via_count',
          t,
          PCB_DRC_CODE.DRCE_VIA_COUNT_OUT_OF_RANGE,
          `(${this.ruleName(t, 'viaCountMax')} max count ${viaCountMax}; actual ${viaCount})`,
          items,
        ),
      );
    }

    const impedance = t.impedance ?? undefined;

    return {
      net: aNet,
      netclass: t.netclass,
      length,
      delay: t.stats.TotalDelay(),
      viaCount,
      ...(lengthMinIU !== undefined ? { lengthMin: lengthMinIU } : {}),
      ...(lengthMaxIU !== undefined ? { lengthMax: lengthMaxIU } : {}),
      deltaToTarget:
        lengthMaxIU !== undefined && length > lengthMaxIU
          ? length - lengthMaxIU
          : lengthMinIU !== undefined && length < lengthMinIU
            ? length - lengthMinIU
            : 0,
      ...(groupNets.length > 1 ? { targetLength } : {}),
      skew,
      ...(skewMaxIU !== undefined ? { skewMax: skewMaxIU } : {}),
      ...(impedance !== undefined ? { impedance } : {}),
      ...(targetImpedance !== undefined ? { impedanceTarget: targetImpedance } : {}),
      ...(impedance !== undefined && targetImpedance !== undefined
        ? { impedanceDelta: impedance - targetImpedance }
        : {}),
      violations,
    };
  }

  /**
   * Recalculate every tracked net from the board and report the difference from
   * the cached value. Zero everywhere means the incremental path never drifted
   * from a full calculation — the check a drag runs when it is released.
   */
  verify(): { net: string; drift: number }[] {
    const out: { net: string; drift: number }[] = [];

    for (const t of this.tracked.values()) {
      const items = this.lengthItemsOf(t.boardItems);
      const fresh = this.calculate(items);

      out.push({ net: t.net, drift: fresh.TotalLength() - t.stats.TotalLength() });
    }

    return out;
  }

  private violation(
    aKind: LiveViolationKind,
    aTracked: TrackedNet,
    aCode: PCB_DRC_CODE,
    aDetail: string,
    aItems: string[],
  ): LiveViolation {
    const item = DRC_ITEM.Create(aCode);

    if (item) item.SetErrorDetail(aDetail);

    const ruleId =
      aKind === 'length'
        ? (aTracked.sources.lengthMax ?? aTracked.sources.lengthMin ?? aTracked.net)
        : aKind === 'skew'
          ? (aTracked.sources.skew ?? aTracked.net)
          : (aTracked.sources.viaCountMax ?? aTracked.net);

    return {
      kind: aKind,
      rule: this.ruleNames.get(ruleId) ?? ruleId,
      ruleId,
      message: item ? item.GetErrorMessage(true) : aDetail,
      severity: severityName(this.board.GetDesignSettings().GetSeverity(aCode)),
      items: aItems,
    };
  }

  /** The board items of one net: its tracks and vias, then its pads. */
  private itemsOfNet(aNetCode: number): BOARD_CONNECTED_ITEM[] {
    const items: BOARD_CONNECTED_ITEM[] = [];

    for (const track of this.board.Tracks()) {
      if (track.GetNetCode() === aNetCode) items.push(track);
    }

    for (const pad of this.board.GetPads()) {
      if (pad.GetNetCode() === aNetCode) items.push(pad);
    }

    return items;
  }

  private lengthItemsOf(
    aBoardItems: readonly BOARD_CONNECTED_ITEM[],
  ): LENGTH_DELAY_CALCULATION_ITEM[] {
    const calc = this.board.GetLengthCalculation();
    const items: LENGTH_DELAY_CALCULATION_ITEM[] = [];

    for (const boardItem of aBoardItems) {
      const item = calc.GetLengthCalculationItem(boardItem);

      if (item.Type() !== LENGTH_DELAY_CALCULATION_ITEM_TYPE.UNKNOWN) items.push(item);
    }

    return items;
  }

  private previewItems(
    aNet: string,
    aSegments: readonly LiveSegment[],
  ): LENGTH_DELAY_CALCULATION_ITEM[] {
    const netclass = this.board.GetDesignSettings().m_NetSettings.GetEffectiveNetClass(aNet);
    const items: LENGTH_DELAY_CALCULATION_ITEM[] = [];

    for (const segment of aSegments) {
      const item = new LENGTH_DELAY_CALCULATION_ITEM();
      item.SetLine(new SHAPE_LINE_CHAIN([segment.a, segment.b]));
      item.SetLayers(this.board.GetLayerID(segment.layer));
      item.SetEffectiveNetClass(netclass);
      items.push(item);
    }

    return items;
  }

  private calculate(aItems: readonly LENGTH_DELAY_CALCULATION_ITEM[]): LENGTH_DELAY_STATS {
    this.calculations++;

    return this.board.GetLengthCalculation().CalculateLengthDetails(
      [...aItems],
      LENGTH_OPTS,
      null,
      null,
      LENGTH_DELAY_LAYER_OPT.NO_LAYER_DETAIL,
      LENGTH_DELAY_DOMAIN_OPT.WITH_DELAY_DETAIL,
    );
  }

  /**
   * The impedance of the net's dominant track: the (layer, width) pair that
   * carries the most copper. Cached per pair, because it cannot change during a
   * drag and the calculation is the expensive half.
   */
  private impedanceOf(
    aBoardItems: readonly BOARD_CONNECTED_ITEM[],
    aTarget: number | undefined,
  ): number | undefined {
    if (aTarget === undefined) return undefined;

    const byPair = new Map<string, number>();

    for (const item of aBoardItems) {
      const track = item as unknown as {
        GetLayer?: () => PCB_LAYER_ID;
        GetWidth?: () => number;
        GetLength?: () => number;
      };

      if (!track.GetLayer || !track.GetWidth) continue;

      const layer = track.GetLayer();
      const width = track.GetWidth();
      const length = track.GetLength ? track.GetLength() : 0;
      const key = `${layer}:${width}`;

      byPair.set(key, (byPair.get(key) ?? 0) + length);
    }

    let dominant: string | null = null;
    let longest = -1;

    for (const [key, length] of byPair) {
      if (length > longest) {
        longest = length;
        dominant = key;
      }
    }

    if (dominant === null) return undefined;

    const cached = this.impedanceCache.get(dominant);

    if (cached !== undefined) return cached ?? undefined;

    const [layer, width] = dominant.split(':').map(Number) as [PCB_LAYER_ID, number];
    const z0 = trackImpedance(this.board, layer, width);

    this.impedanceCache.set(dominant, z0);

    return z0 ?? undefined;
  }
}
