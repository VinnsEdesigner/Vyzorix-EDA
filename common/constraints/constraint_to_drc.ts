// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * `.kicad_dru` generation: the one writer from the constraint set to DRC.
 *
 * The constraint set is the source of truth; this file is how the existing
 * checkers read it. Every emitted rule uses a constraint type the pinned parser
 * already knows (`pcbnew/drc/drc_rule_parser.ts`: `track_width`, `clearance`,
 * `diff_pair_gap`, `diff_pair_uncoupled`, `length`, `skew`, `via_count`) and a
 * condition the pinned expression language already registers
 * (`pcbnew/pcbexpr_functions.ts`: `hasExactNetclass`, `inDiffPair`, `fromTo`).
 *
 * ### Why net/bus/group rules become netclasses
 *
 * The condition language names a class or a diff pair, not an arbitrary net.
 * So a `net`, `bus` or `match_group` rule is emitted against a generated
 * netclass (`VYZ_<id>`) and the caller applies `netclassAssignments`. That keeps
 * the generated file valid without inventing a condition function.
 *
 * ### What is not a DRC constraint
 *
 * `targetImpedance` and `layers` have no DRC constraint type. They are not
 * silently dropped: the generator names them in `warnings`, because a rule that
 * appears to work and does nothing is the failure this project keeps avoiding.
 */
import {
  CONSTRAINT_VALUE_KEYS,
  globMatches,
  type ConstraintRule,
  type ConstraintSet,
} from './constraint_model.js';

export interface DrcGenerationOptions {
  /** The board's net names, for expanding a bus pattern into assignments. */
  nets?: readonly string[];
}

export interface DrcGeneration {
  text: string;
  /** Generated netclass → nets, plus any the set already carried. */
  netclassAssignments: Record<string, string[]>;
  warnings: string[];
}

/** A length in mm, with no trailing zeros: `0.2mm`, `1mm`, `0.125mm`. */
export function formatMm(aValue: number): string {
  return `${Number(aValue.toFixed(4))}mm`;
}

/** A name the condition language and the file can both carry. */
function sanitiseClass(aId: string): string {
  return `VYZ_${aId.replace(/[^A-Za-z0-9_]/g, '_')}`;
}

/** `U1:A1-U2:B1` → the two footprint refs `fromTo` wants. */
function pinPairRefs(aValue: string): { from: string; to: string } | null {
  const halves = aValue.split('-');
  if (halves.length !== 2) return null;

  const refOf = (aHalf: string): string => aHalf.split(':')[0] ?? '';
  const from = refOf(halves[0]!);
  const to = refOf(halves[1]!);

  return from !== '' && to !== '' ? { from, to } : null;
}

/** The rule's constraints, in the file's syntax. */
function constraintLines(aRule: ConstraintRule, aWarnings: string[]): string[] {
  const lines: string[] = [];
  const v = aRule.values;

  if (v.trackWidth !== undefined) lines.push(`(constraint track_width (min ${formatMm(v.trackWidth)}))`);
  if (v.clearance !== undefined) lines.push(`(constraint clearance (min ${formatMm(v.clearance)}))`);
  if (v.diffPairGap !== undefined) {
    lines.push(`(constraint diff_pair_gap (opt ${formatMm(v.diffPairGap)}))`);
  }
  if (v.diffPairUncoupled !== undefined) {
    lines.push(`(constraint diff_pair_uncoupled (max ${formatMm(v.diffPairUncoupled)}))`);
  }
  if (v.lengthMin !== undefined || v.lengthMax !== undefined) {
    const parts: string[] = [];
    if (v.lengthMin !== undefined) parts.push(`(min ${formatMm(v.lengthMin)})`);
    if (v.lengthMax !== undefined) parts.push(`(max ${formatMm(v.lengthMax)})`);
    lines.push(`(constraint length ${parts.join(' ')})`);
  }
  if (v.skew !== undefined) lines.push(`(constraint skew (max ${formatMm(v.skew)}))`);
  if (v.viaCountMax !== undefined) lines.push(`(constraint via_diameter (max ${v.viaCountMax}))`);

  if (v.targetImpedance !== undefined) {
    aWarnings.push(
      `rule "${aRule.name}": target_impedance is not a DRC constraint; it drives SI and width recalc`,
    );
  }
  if (v.layers !== undefined) {
    aWarnings.push(`rule "${aRule.name}": layers is applied by the router, not by DRC`);
  }

  return lines;
}

/** The condition and, when one is generated, the netclass assignment. */
function conditionFor(
  aRule: ConstraintRule,
  aOptions: DrcGenerationOptions,
  aWarnings: string[],
): { condition: string; assignment?: { name: string; nets: string[] } } | null {
  const value = aRule.scope.value;

  switch (aRule.scope.kind) {
    case 'class':
      return { condition: `A.hasExactNetclass('${value}')` };
    case 'diff_pair':
      return { condition: `A.inDiffPair('${value}')` };
    case 'pin_pair': {
      const refs = pinPairRefs(value);
      if (!refs) {
        aWarnings.push(`rule "${aRule.name}": pin pair "${value}" is not FROM:TO`);
        return null;
      }
      return { condition: `A.fromTo('${refs.from}','${refs.to}')` };
    }
    case 'net': {
      const name = sanitiseClass(aRule.id);
      return { condition: `A.hasExactNetclass('${name}')`, assignment: { name, nets: [value] } };
    }
    case 'bus': {
      const name = sanitiseClass(aRule.id);
      const nets = aOptions.nets
        ? aOptions.nets.filter((net) => globMatches(value, net))
        : [...(aRule.members ?? [])];

      if (nets.length === 0) {
        aWarnings.push(`rule "${aRule.name}": bus "${value}" matched no net`);
      }
      return { condition: `A.hasExactNetclass('${name}')`, assignment: { name, nets } };
    }
    case 'match_group': {
      const name = sanitiseClass(aRule.id);
      const nets = [...(aRule.members ?? [])];
      if (nets.length === 0) aWarnings.push(`rule "${aRule.name}": match group has no members`);
      return { condition: `A.hasExactNetclass('${name}')`, assignment: { name, nets } };
    }
    default:
      aWarnings.push(`rule "${aRule.name}": unknown scope`);
      return null;
  }
}

/** Generate the `.kicad_dru` text and the netclass assignments it needs. */
export function generateDrcRules(
  aSet: ConstraintSet,
  aOptions: DrcGenerationOptions = {},
): DrcGeneration {
  const warnings: string[] = [];
  const netclassAssignments: Record<string, string[]> = {};
  const rules: string[] = [];

  for (const rule of aSet.rules) {
    if (!rule.enabled) continue;

    // A quote in a name or value would break the expression; refuse, do not
    // emit a rule that cannot parse.
    if (/['"]/.test(rule.scope.value) || /['"]/.test(rule.name)) {
      warnings.push(`rule "${rule.name}": a quote in its name or scope is not supported`);
      continue;
    }

    const constraints = constraintLines(rule, warnings);
    if (constraints.length === 0) continue;

    const target = conditionFor(rule, aOptions, warnings);
    if (!target) continue;

    if (target.assignment) netclassAssignments[target.assignment.name] = target.assignment.nets;

    rules.push(
      [
        `(rule "VYZ ${rule.name}"`,
        ...constraints.map((line) => `  ${line}`),
        `  (condition "${target.condition}"))`,
      ].join('\n'),
    );
  }

  for (const [name, nets] of Object.entries(aSet.netclassAssignments ?? {})) {
    netclassAssignments[name] = [...nets];
  }

  const text = rules.length === 0 ? '(version 1)\n' : `(version 1)\n\n${rules.join('\n\n')}\n`;
  return { text, netclassAssignments, warnings };
}

/** Exported for a test that wants the value keys the generator can carry. */
export const DRC_CARRIED_VALUES = CONSTRAINT_VALUE_KEYS.filter(
  (key) => key !== 'targetImpedance' && key !== 'layers' && key !== 'diffPairPartner',
);
