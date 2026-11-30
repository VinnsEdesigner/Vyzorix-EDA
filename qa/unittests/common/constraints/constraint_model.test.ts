// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * The constraint model, sidecar and CSV: resolution order, field-level merge,
 * and a round trip that loses nothing.
 */
import { describe, expect, it } from 'vitest';
import {
  globMatches,
  resolveConstraint,
  validateConstraintSet,
  type ConstraintRule,
  type ConstraintSet,
} from '@vyzorix/common/constraints/constraint_model.js';
import { parseConstraintSet, serialiseConstraintSet } from '@vyzorix/common/constraints/constraint_file.js';
import { constraintSetFromCsv, constraintSetToCsv } from '@vyzorix/common/constraints/constraint_csv.js';

function rule(partial: Partial<ConstraintRule> & Pick<ConstraintRule, 'id' | 'scope'>): ConstraintRule {
  return {
    name: partial.id,
    enabled: true,
    priority: 0,
    values: {},
    source: 'user',
    ...partial,
  };
}

function set(...rules: ConstraintRule[]): ConstraintSet {
  return { version: 1, rules };
}

describe('resolution order', () => {
  it('pin pair beats diff pair beats group beats bus beats net beats class', () => {
    const set1 = set(
      rule({ id: 'class', scope: { kind: 'class', value: 'DDR' }, values: { clearance: 0.2 } }),
      rule({ id: 'net', scope: { kind: 'net', value: 'DDR_DQ0' }, values: { clearance: 0.15 } }),
      rule({ id: 'bus', scope: { kind: 'bus', value: 'DDR_DQ*' }, values: { lengthMax: 40 } }),
      rule({
        id: 'group',
        scope: { kind: 'match_group', value: 'DQ0-7' },
        members: ['DDR_DQ0'],
        values: { skew: 0.5 },
      }),
      rule({
        id: 'pair',
        scope: { kind: 'diff_pair', value: 'DDR_DQ' },
        values: { diffPairGap: 0.2 },
      }),
      rule({
        id: 'pin',
        scope: { kind: 'pin_pair', value: 'U1:A1-U2:B1' },
        values: { lengthMax: 35 },
      }),
    );

    const resolved = resolveConstraint(set1, {
      net: 'DDR_DQ0',
      netclass: 'DDR',
      diffPair: 'DDR_DQ',
      matchGroups: ['DQ0-7'],
      pinPair: 'U1:A1-U2:B1',
    });

    expect(resolved.values.clearance).toBe(0.15); // net over class
    expect(resolved.values.diffPairGap).toBe(0.2);
    expect(resolved.values.skew).toBe(0.5);
    expect(resolved.values.lengthMax).toBe(35); // pin pair over bus/group
    expect(resolved.sources.clearance).toBe('net');
    expect(resolved.sources.lengthMax).toBe('pin');
  });

  it('a narrower rule inherits the fields it does not set', () => {
    const resolved = resolveConstraint(
      set(
        rule({
          id: 'class',
          scope: { kind: 'class', value: 'DDR' },
          values: { trackWidth: 0.12, clearance: 0.2 },
        }),
        rule({ id: 'net', scope: { kind: 'net', value: 'DDR_CLK' }, values: { clearance: 0.18 } }),
      ),
      { net: 'DDR_CLK', netclass: 'DDR' },
    );

    expect(resolved.values.clearance).toBe(0.18);
    expect(resolved.values.trackWidth).toBe(0.12);
    expect(resolved.sources.trackWidth).toBe('class');
  });

  it('priority breaks a tie at the same specificity', () => {
    const resolved = resolveConstraint(
      set(
        rule({
          id: 'low',
          scope: { kind: 'net', value: 'VCC' },
          priority: 1,
          values: { trackWidth: 0.3 },
        }),
        rule({
          id: 'high',
          scope: { kind: 'net', value: 'VCC' },
          priority: 5,
          values: { trackWidth: 0.5 },
        }),
      ),
      { net: 'VCC' },
    );

    expect(resolved.values.trackWidth).toBe(0.5);
    expect(resolved.sources.trackWidth).toBe('high');
  });

  it('ignores a disabled rule', () => {
    const resolved = resolveConstraint(
      set(
        rule({
          id: 'off',
          enabled: false,
          scope: { kind: 'class', value: 'X' },
          values: { clearance: 9 },
        }),
      ),
      { netclass: 'X' },
    );

    expect(resolved.values.clearance).toBeUndefined();
  });

  it('matches a bus pattern and not its neighbours', () => {
    expect(globMatches('DDR_DQ*', 'DDR_DQ0')).toBe(true);
    expect(globMatches('DDR_DQ*', 'DDR_CLK')).toBe(false);
    expect(globMatches('DDR_DQ?', 'DDR_DQ0')).toBe(true);
    expect(globMatches('DDR_DQ?', 'DDR_DQ10')).toBe(false);
  });
});

describe('validation', () => {
  it('reports a duplicate id, a negative value and an inverted length range', () => {
    const problems = validateConstraintSet(
      set(
        rule({ id: 'a', scope: { kind: 'net', value: 'N1' }, values: { clearance: -1 } }),
        rule({ id: 'a', scope: { kind: 'net', value: 'N2' } }),
        rule({
          id: 'b',
          scope: { kind: 'net', value: 'N3' },
          values: { lengthMin: 40, lengthMax: 30 },
        }),
      ),
    );

    expect(problems.some((p) => /duplicate/.test(p.message))).toBe(true);
    expect(problems.some((p) => /clearance/.test(p.path))).toBe(true);
    expect(problems.some((p) => /greater than/.test(p.message))).toBe(true);
  });

  it('a match group without members is a problem', () => {
    const problems = validateConstraintSet(
      set(rule({ id: 'g', scope: { kind: 'match_group', value: 'DQ' } })),
    );
    expect(problems.some((p) => /needs members/.test(p.message))).toBe(true);
  });
});

describe('the sidecar', () => {
  it('round-trips a set byte for byte', () => {
    const original = set(
      rule({
        id: 'r1',
        name: 'DDR data',
        scope: { kind: 'bus', value: 'DDR_DQ*' },
        values: { trackWidth: 0.12, lengthMax: 40, targetImpedance: 50 },
      }),
      rule({
        id: 'r2',
        name: 'PCIe pair',
        scope: { kind: 'diff_pair', value: 'PCIE_TX' },
        values: { diffPairGap: 0.15, diffPairUncoupled: 0.5 },
      }),
    );

    const text = serialiseConstraintSet(original);
    const parsed = parseConstraintSet(text);
    expect(parsed.problems).toEqual([]);
    expect(serialiseConstraintSet(parsed.set)).toBe(text);
  });

  it('keeps keys it does not understand, at every level', () => {
    const text = JSON.stringify({
      version: 1,
      futureTop: 7,
      rules: [
        {
          id: 'r',
          name: 'R',
          enabled: true,
          priority: 0,
          scope: { kind: 'net', value: 'N' },
          values: { clearance: 0.2, futureValue: 'x' },
          futureRule: true,
          source: 'user',
        },
      ],
    });

    const parsed = parseConstraintSet(text);
    const out = serialiseConstraintSet(parsed.set);
    expect(out).toContain('"futureTop": 7');
    expect(out).toContain('"futureRule": true');
    expect(out).toContain('"futureValue": "x"');
    expect(parsed.set.rules[0]!.values.clearance).toBe(0.2);
  });

  it('reports malformed JSON and a newer version instead of guessing', () => {
    expect(parseConstraintSet('{').problems[0]?.message).toMatch(/not JSON/);
    expect(parseConstraintSet(JSON.stringify({ version: 2, rules: [] })).problems[0]?.message).toMatch(
      /unsupported version/,
    );
  });
});

describe('the CSV', () => {
  it('round-trips the rules', () => {
    const original = set(
      rule({
        id: 'r1',
        name: 'Data, byte lane',
        scope: { kind: 'bus', value: 'DDR_DQ*' },
        values: { trackWidth: 0.12, lengthMin: 30, lengthMax: 40, layers: ['F.Cu', 'In1.Cu'] },
      }),
      rule({
        id: 'r2',
        name: 'Pair',
        scope: { kind: 'diff_pair', value: 'PCIE_TX' },
        values: { diffPairGap: 0.15 },
      }),
    );

    const csv = constraintSetToCsv(original);
    const back = constraintSetFromCsv(csv);
    expect(back.problems).toEqual([]);
    expect(back.set.rules).toEqual(original.rules);
  });

  it('an empty cell means inherit, not zero', () => {
    const csv = [
      'id,name,enabled,priority,scope_kind,scope_value,clearance,length_max',
      'r,R,true,0,net,N,,35',
    ].join('\n');

    const back = constraintSetFromCsv(csv);
    expect(back.set.rules[0]!.values.clearance).toBeUndefined();
    expect(back.set.rules[0]!.values.lengthMax).toBe(35);
  });
});
