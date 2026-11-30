// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * The constraint model: the single source of truth every consumer reads.
 *
 * `docs/extension-contract.md` says it in one line — DRC, the router, the
 * tuner and every SI/PI consumer read this object, never a local literal and
 * never a second copy. This file is that object and the one resolver over it.
 *
 * ### Why scopes, not a netclass
 *
 * A netclass is one level. Allegro's power is five levels that override each
 * other, so the scope is the unit here: `class`, `net`, `bus`, `diff_pair`,
 * `match_group`, `pin_pair`. Resolution takes the most **specific** matching
 * scope (pin pair > diff pair > match group > bus > net > class) and a higher
 * `priority` breaks a tie. A broader rule is inherited field by field, so a
 * narrower rule that sets only `lengthMax` keeps the broader rule's width.
 *
 * ### Units
 *
 * Lengths are millimetres, impedance is ohms, `viaCountMax` is a count. The
 * DRC generator appends `mm`; nothing else converts.
 */

/** `ConstraintScopeKind`: the level a rule applies at, broadest first. */
export type ConstraintScopeKind = 'class' | 'net' | 'bus' | 'diff_pair' | 'match_group' | 'pin_pair';

/**
 * How specific each scope is. Higher wins. The order is the contract's:
 * pin_pair > diff_pair > match_group > bus > net > class.
 */
export const SCOPE_SPECIFICITY: Readonly<Record<ConstraintScopeKind, number>> = {
  class: 0,
  net: 1,
  bus: 2,
  match_group: 3,
  diff_pair: 4,
  pin_pair: 5,
};

export interface ConstraintScope {
  kind: ConstraintScopeKind;
  /**
   * The class name, net name, bus pattern (`DDR_DQ*`), diff-pair base name,
   * match-group name, or `FROM:TO` pin pair.
   */
  value: string;
}

/** The electrical values a rule can set. Absent means "inherit". */
export interface ConstraintValues {
  /** Track width in mm. */
  trackWidth?: number;
  /** Copper clearance in mm. */
  clearance?: number;
  /** Diff-pair gap in mm. */
  diffPairGap?: number;
  /** Maximum uncoupled length in mm. */
  diffPairUncoupled?: number;
  /** Target impedance in ohms. Not a DRC constraint; used by SI and recalc. */
  targetImpedance?: number;
  /** Minimum total length in mm. */
  lengthMin?: number;
  /** Maximum total length in mm. */
  lengthMax?: number;
  /** Maximum intra-group skew in mm. */
  skew?: number;
  /** Maximum via count. */
  viaCountMax?: number;
  /** Allowed layers, by name. */
  layers?: string[];
  /** The other half of a diff pair, by net name. */
  diffPairPartner?: string;
}

/** The value keys, for iterating without listing them twice. */
export const CONSTRAINT_VALUE_KEYS = [
  'trackWidth',
  'clearance',
  'diffPairGap',
  'diffPairUncoupled',
  'targetImpedance',
  'lengthMin',
  'lengthMax',
  'skew',
  'viaCountMax',
  'layers',
  'diffPairPartner',
] as const satisfies readonly (keyof ConstraintValues)[];

/** `ConstraintRule`: one scoped rule. */
export interface ConstraintRule {
  id: string;
  name: string;
  enabled: boolean;
  /** Breaks a tie between two rules at the same specificity. Higher wins. */
  priority: number;
  scope: ConstraintScope;
  values: ConstraintValues;
  /**
   * The nets a `match_group` covers. A `bus` may carry them too; when it does
   * not, the DRC generator expands its pattern against the board's nets.
   */
  members?: string[];
  source: 'user' | 'imported' | 'preset';
  /** Keys the reader did not recognise, kept so a round trip loses nothing. */
  extra?: Record<string, unknown>;
  /** Unrecognised keys inside `values`, kept for the same reason. */
  valuesExtra?: Record<string, unknown>;
}

/** `ConstraintSet`: the sidecar's whole content. */
export interface ConstraintSet {
  version: 1;
  rules: ConstraintRule[];
  /**
   * Generated netclass name → net names. Filled by the DRC generator for the
   * scopes KiCad's condition language cannot name directly (net/bus/group).
   */
  netclassAssignments?: Record<string, string[]>;
  /** Keys the reader did not recognise. */
  extra?: Record<string, unknown>;
}

/** What a net looks like to the resolver. */
export interface ConstraintTarget {
  net?: string;
  netclass?: string;
  diffPair?: string;
  matchGroups?: readonly string[];
  /** `FROM:TO`, matching a `pin_pair` rule's value. */
  pinPair?: string;
}

/** The resolved values, and which rule set each. */
export interface ResolvedConstraint {
  values: ConstraintValues;
  sources: Partial<Record<keyof ConstraintValues, string>>;
}

/** `*` matches any run, `?` one character; everything else is literal. */
export function globMatches(aPattern: string, aText: string): boolean {
  let re = '^';

  for (const ch of aPattern) {
    if (ch === '*') re += '.*';
    else if (ch === '?') re += '.';
    else re += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  return new RegExp(`${re}$`).test(aText);
}

/** Whether a rule's scope covers a target. */
export function scopeMatches(aScope: ConstraintScope, aTarget: ConstraintTarget): boolean {
  switch (aScope.kind) {
    case 'class':
      return aTarget.netclass === aScope.value;
    case 'net':
      return aTarget.net === aScope.value;
    case 'bus':
      return aTarget.net !== undefined && globMatches(aScope.value, aTarget.net);
    case 'diff_pair':
      return aTarget.diffPair === aScope.value;
    case 'match_group':
      return aTarget.matchGroups?.includes(aScope.value) ?? false;
    case 'pin_pair':
      return aTarget.pinPair === aScope.value;
    default:
      return false;
  }
}

/**
 * The effective values for a target: the most specific matching rule wins, a
 * higher priority breaks a tie, and a narrower rule that leaves a field unset
 * inherits the broader one.
 */
export function resolveConstraint(
  aSet: ConstraintSet,
  aTarget: ConstraintTarget,
): ResolvedConstraint {
  const matching = aSet.rules
    .filter((rule) => rule.enabled && scopeMatches(rule.scope, aTarget))
    .sort((a, b) => {
      const bySpecificity = SCOPE_SPECIFICITY[b.scope.kind] - SCOPE_SPECIFICITY[a.scope.kind];
      if (bySpecificity !== 0) return bySpecificity;
      return a.priority - b.priority;
    });

  const values: ConstraintValues = {};
  const sources: Partial<Record<keyof ConstraintValues, string>> = {};

  for (const rule of matching) {
    for (const key of CONSTRAINT_VALUE_KEYS) {
      const value = rule.values[key];
      if (value === undefined) continue;

      // Arrays are copied so a caller cannot mutate the rule through the result.
      (values as Record<string, unknown>)[key] = Array.isArray(value) ? [...value] : value;
      sources[key] = rule.id;
    }
  }

  return { values, sources };
}

/** A problem a set carries, by JSON-ish path. */
export interface ConstraintProblem {
  path: string;
  message: string;
}

const VALUE_IS_NON_NEGATIVE: readonly (keyof ConstraintValues)[] = [
  'trackWidth',
  'clearance',
  'diffPairGap',
  'diffPairUncoupled',
  'lengthMin',
  'lengthMax',
  'skew',
  'viaCountMax',
];

/** Every rule and value is well-formed. */
export function validateConstraintSet(aSet: ConstraintSet): ConstraintProblem[] {
  const problems: ConstraintProblem[] = [];
  const ids = new Set<string>();

  aSet.rules.forEach((rule, i) => {
    const path = `rules[${i}]`;

    if (rule.id === '') problems.push({ path: `${path}.id`, message: 'a rule needs an id' });
    else if (ids.has(rule.id)) {
      problems.push({ path: `${path}.id`, message: `duplicate rule id "${rule.id}"` });
    } else ids.add(rule.id);

    if (rule.name === '') problems.push({ path: `${path}.name`, message: 'a rule needs a name' });
    if (rule.scope.value === '') {
      problems.push({ path: `${path}.scope.value`, message: 'a scope needs a value' });
    }

    if (!(rule.scope.kind in SCOPE_SPECIFICITY)) {
      problems.push({ path: `${path}.scope.kind`, message: `unknown scope "${rule.scope.kind}"` });
    }

    for (const key of VALUE_IS_NON_NEGATIVE) {
      const value = rule.values[key];
      if (value === undefined) continue;
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
        problems.push({ path: `${path}.values.${key}`, message: `${key} must be a number ≥ 0` });
      }
    }

    if (rule.values.targetImpedance !== undefined) {
      const z = rule.values.targetImpedance;
      if (typeof z !== 'number' || !Number.isFinite(z) || z <= 0) {
        problems.push({ path: `${path}.values.targetImpedance`, message: 'impedance must be > 0' });
      }
    }

    if (
      rule.values.lengthMin !== undefined &&
      rule.values.lengthMax !== undefined &&
      rule.values.lengthMin > rule.values.lengthMax
    ) {
      problems.push({
        path: `${path}.values.lengthMin`,
        message: 'lengthMin is greater than lengthMax',
      });
    }

    if (
      rule.scope.kind === 'match_group' &&
      (rule.members === undefined || rule.members.length === 0)
    ) {
      problems.push({ path: `${path}.members`, message: 'a match group needs members' });
    }
  });

  return problems;
}
