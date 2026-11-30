// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * The constraint set → `.kicad_dru`. Every generated file is fed back through
 * the ported parser, so a rule that would not load fails the test rather than
 * reaching a board.
 */
import { describe, expect, it } from 'vitest';
import { pcbMmToIU as mmToIU } from '@vyzorix/common/eda_units.js';
import {
  type ConstraintRule,
  type ConstraintSet,
} from '@vyzorix/common/constraints/constraint_model.js';
import { generateDrcRules } from '@vyzorix/common/constraints/constraint_to_drc.js';
import { parseDrcRules } from '@vyzorix/pcbnew/drc/drc_rule_view.js';

const MM = (n: number): number => mmToIU(n);

function rule(partial: Partial<ConstraintRule> & Pick<ConstraintRule, 'id' | 'scope'>): ConstraintRule {
  return { name: partial.id, enabled: true, priority: 0, values: {}, source: 'user', ...partial };
}

function set(...rules: ConstraintRule[]): ConstraintSet {
  return { version: 1, rules };
}

/** Parse generated text and return the rule whose name ends with aName. */
function parsedRule(aText: string, aName: string) {
  const parsed = parseDrcRules(aText);
  expect(parsed.errors, aText).toEqual([]);
  return parsed.rules.find((r) => r.name === `VYZ ${aName}`);
}

describe('generateDrcRules', () => {
  it('emits a class rule that the ported parser loads', () => {
    const out = generateDrcRules(
      set(
        rule({
          id: 'c1',
          name: 'DDR class',
          scope: { kind: 'class', value: 'DDR' },
          values: { trackWidth: 0.12, clearance: 0.2 },
        }),
      ),
    );

    expect(out.text).toContain('(version 1)');
    expect(out.warnings).toEqual([]);

    const parsed = parsedRule(out.text, 'DDR class')!;
    expect(parsed).toBeDefined();

    const width = parsed.constraints.find((c) => c.type === 'track_width');
    expect(width?.value.min).toBe(MM(0.12));

    const clearance = parsed.constraints.find((c) => c.type === 'clearance');
    expect(clearance?.value.min).toBe(MM(0.2));
  });

  it('emits diff-pair gap and uncoupled constraints', () => {
    const out = generateDrcRules(
      set(
        rule({
          id: 'p1',
          name: 'PCIe TX',
          scope: { kind: 'diff_pair', value: 'PCIE_TX' },
          values: { diffPairGap: 0.15, diffPairUncoupled: 0.5 },
        }),
      ),
    );

    const parsed = parsedRule(out.text, 'PCIe TX')!;
    const gap = parsed.constraints.find((c) => c.type === 'diff_pair_gap');
    expect(gap?.value.opt).toBe(MM(0.15));

    const uncoupled = parsed.constraints.find(
      (c) => c.type === 'diff_pair_uncoupled',
    );
    expect(uncoupled?.value.max).toBe(MM(0.5));
  });

  it('emits a pin-pair length and skew rule', () => {
    const out = generateDrcRules(
      set(
        rule({
          id: 'pp',
          name: 'DQ0 to CLK',
          scope: { kind: 'pin_pair', value: 'U1:A1-U2:B1' },
          values: { lengthMin: 30, lengthMax: 35, skew: 0.1 },
        }),
      ),
    );

    const parsed = parsedRule(out.text, 'DQ0 to CLK')!;
    const length = parsed.constraints.find((c) => c.type === 'length');
    expect(length?.value.min).toBe(MM(30));
    expect(length?.value.max).toBe(MM(35));

    const skew = parsed.constraints.find((c) => c.type === 'skew');
    expect(skew?.value.max).toBe(MM(0.1));
  });

  it('generates a netclass for a net rule and returns the assignment', () => {
    const out = generateDrcRules(
      set(
        rule({
          id: 'n1',
          name: 'VCC',
          scope: { kind: 'net', value: 'VCC' },
          values: { trackWidth: 0.5 },
        }),
      ),
    );

    expect(out.netclassAssignments['VYZ_n1']).toEqual(['VCC']);
    expect(out.text).toContain("A.hasExactNetclass('VYZ_n1')");
    expect(parsedRule(out.text, 'VCC')).toBeDefined();
  });

  it('expands a bus pattern against the board nets', () => {
    const out = generateDrcRules(
      set(
        rule({
          id: 'b1',
          name: 'DDR data',
          scope: { kind: 'bus', value: 'DDR_DQ*' },
          values: { clearance: 0.15 },
        }),
      ),
      { nets: ['DDR_DQ0', 'DDR_DQ1', 'DDR_CLK', 'VCC'] },
    );

    expect(out.netclassAssignments['VYZ_b1']).toEqual(['DDR_DQ0', 'DDR_DQ1']);
    expect(out.warnings).toEqual([]);
  });

  it('names a bus that matched nothing instead of emitting a dead rule', () => {
    const out = generateDrcRules(
      set(
        rule({
          id: 'b2',
          name: 'Empty bus',
          scope: { kind: 'bus', value: 'NOPE*' },
          values: { clearance: 0.15 },
        }),
      ),
      { nets: ['DDR_DQ0'] },
    );

    expect(out.warnings.some((w) => /matched no net/.test(w))).toBe(true);
    expect(out.netclassAssignments['VYZ_b2']).toEqual([]);
  });

  it('a match group uses its members', () => {
    const out = generateDrcRules(
      set(
        rule({
          id: 'g1',
          name: 'DQ0-7',
          scope: { kind: 'match_group', value: 'DQ0-7' },
          members: ['DDR_DQ0', 'DDR_DQ1'],
          values: { skew: 0.05 },
        }),
      ),
    );

    expect(out.netclassAssignments['VYZ_g1']).toEqual(['DDR_DQ0', 'DDR_DQ1']);
  });

  it('names impedance and layers rather than dropping them', () => {
    const out = generateDrcRules(
      set(
        rule({
          id: 'z',
          name: 'Impedance only',
          scope: { kind: 'net', value: 'N' },
          values: { targetImpedance: 50, layers: ['F.Cu'] },
        }),
      ),
    );

    expect(out.warnings.some((w) => /target_impedance/.test(w))).toBe(true);
    expect(out.warnings.some((w) => /layers/.test(w))).toBe(true);
    // No constraint lines, so no empty rule is emitted.
    expect(out.text).toBe('(version 1)\n');
  });

  it('skips a disabled rule', () => {
    const out = generateDrcRules(
      set(
        rule({
          id: 'off',
          name: 'Off',
          enabled: false,
          scope: { kind: 'class', value: 'X' },
          values: { clearance: 0.2 },
        }),
      ),
    );
    expect(out.text).toBe('(version 1)\n');
  });
});
