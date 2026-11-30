// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * The sidecar file: `<project>.vyz_constraints`, JSON, versioned.
 *
 * It lives beside the project rather than inside `.kicad_pro`/`.kicad_pcb`, so
 * the board stays openable by KiCad while the constraint set carries what KiCad
 * cannot express. The reader is deliberately forgiving in the one direction that
 * matters: **a key it does not recognise is kept**, at the set, rule and value
 * level, so a newer writer's file survives a round trip through this build. That
 * is the same rule the jobset reader follows.
 */
import {
  CONSTRAINT_VALUE_KEYS,
  type ConstraintProblem,
  type ConstraintRule,
  type ConstraintSet,
  type ConstraintScopeKind,
  type ConstraintValues,
  validateConstraintSet,
} from './constraint_model.js';

/** The only schema version this build writes. */
export const CONSTRAINT_FILE_VERSION = 1;

export interface ConstraintParseResult {
  set: ConstraintSet;
  problems: ConstraintProblem[];
}

const EMPTY: ConstraintSet = { version: 1, rules: [] };

const isObject = (aValue: unknown): aValue is Record<string, unknown> =>
  typeof aValue === 'object' && aValue !== null && !Array.isArray(aValue);

const knownKeys = new Set(['version', 'rules', 'netclassAssignments']);

const RULE_KEYS = new Set(['id', 'name', 'enabled', 'priority', 'scope', 'values', 'members', 'source']);

const VALUE_KEYS = new Set<string>(CONSTRAINT_VALUE_KEYS);

/** Read a sidecar. A malformed file yields an empty set and the reason. */
export function parseConstraintSet(
  aText: string,
  aSource = 'constraints',
): ConstraintParseResult {
  let raw: unknown;

  try {
    raw = JSON.parse(aText);
  } catch (e) {
    return {
      set: { ...EMPTY, rules: [] },
      problems: [
        { path: aSource, message: `not JSON: ${e instanceof Error ? e.message : String(e)}` },
      ],
    };
  }

  if (!isObject(raw)) {
    return { set: { ...EMPTY, rules: [] }, problems: [{ path: aSource, message: 'not an object' }] };
  }

  const problems: ConstraintProblem[] = [];
  const version = raw.version;

  if (version !== undefined && version !== CONSTRAINT_FILE_VERSION) {
    problems.push({
      path: 'version',
      message: `unsupported version ${String(version)} (this build reads ${CONSTRAINT_FILE_VERSION})`,
    });
    return { set: { ...EMPTY, rules: [] }, problems };
  }

  const rules: ConstraintRule[] = [];

  if (raw.rules !== undefined && !Array.isArray(raw.rules)) {
    problems.push({ path: 'rules', message: 'rules must be an array' });
  }

  for (const [i, entry] of (Array.isArray(raw.rules) ? raw.rules : []).entries()) {
    const path = `rules[${i}]`;

    if (!isObject(entry)) {
      problems.push({ path, message: 'a rule must be an object' });
      continue;
    }

    const scope = isObject(entry.scope) ? entry.scope : {};
    const values = isObject(entry.values) ? entry.values : {};

    const rule: ConstraintRule = {
      id: typeof entry.id === 'string' ? entry.id : '',
      name: typeof entry.name === 'string' ? entry.name : '',
      enabled: typeof entry.enabled === 'boolean' ? entry.enabled : true,
      priority: typeof entry.priority === 'number' ? entry.priority : 0,
      scope: {
        kind: (typeof scope.kind === 'string' ? scope.kind : 'class') as ConstraintScopeKind,
        value: typeof scope.value === 'string' ? scope.value : '',
      },
      values: readValues(values),
      source:
        entry.source === 'imported' || entry.source === 'preset' || entry.source === 'user'
          ? entry.source
          : 'user',
    };

    if (Array.isArray(entry.members)) {
      rule.members = entry.members.filter((m): m is string => typeof m === 'string');
    }

    const extra = withoutKeys(entry, RULE_KEYS);
    if (Object.keys(extra).length > 0) rule.extra = extra;

    const valuesExtra = withoutKeys(values, VALUE_KEYS);
    if (Object.keys(valuesExtra).length > 0) rule.valuesExtra = valuesExtra;

    rules.push(rule);
  }

  const set: ConstraintSet = { version: 1, rules };

  if (isObject(raw.netclassAssignments)) {
    const assignments: Record<string, string[]> = {};
    for (const [name, nets] of Object.entries(raw.netclassAssignments)) {
      if (Array.isArray(nets)) assignments[name] = nets.filter((n): n is string => typeof n === 'string');
    }
    set.netclassAssignments = assignments;
  }

  const extra = withoutKeys(raw, knownKeys);
  if (Object.keys(extra).length > 0) set.extra = extra;

  problems.push(...validateConstraintSet(set));
  return { set, problems };
}

/** Write a sidecar. Key order is fixed so a round trip is byte-stable. */
export function serialiseConstraintSet(aSet: ConstraintSet): string {
  const out: Record<string, unknown> = { version: CONSTRAINT_FILE_VERSION };

  out.rules = aSet.rules.map((rule) => {
    const values: Record<string, unknown> = { ...rule.valuesExtra };
    for (const key of CONSTRAINT_VALUE_KEYS) {
      const value = rule.values[key];
      if (value !== undefined) values[key] = value;
    }

    const entry: Record<string, unknown> = { ...rule.extra };
    entry.id = rule.id;
    entry.name = rule.name;
    entry.enabled = rule.enabled;
    entry.priority = rule.priority;
    entry.scope = { kind: rule.scope.kind, value: rule.scope.value };
    entry.values = values;
    if (rule.members !== undefined) entry.members = [...rule.members];
    entry.source = rule.source;
    return entry;
  });

  if (aSet.netclassAssignments !== undefined) {
    const assignments: Record<string, string[]> = {};
    for (const name of Object.keys(aSet.netclassAssignments).sort()) {
      assignments[name] = [...aSet.netclassAssignments[name]!];
    }
    out.netclassAssignments = assignments;
  }

  for (const [key, value] of Object.entries(aSet.extra ?? {})) out[key] = value;

  return `${JSON.stringify(out, null, 2)}\n`;
}

function readValues(aValues: Record<string, unknown>): ConstraintValues {
  const out: ConstraintValues = {};

  for (const key of CONSTRAINT_VALUE_KEYS) {
    const value = aValues[key];

    if (key === 'layers') {
      if (Array.isArray(value)) out.layers = value.filter((v): v is string => typeof v === 'string');
      continue;
    }

    if (key === 'diffPairPartner') {
      if (typeof value === 'string') out.diffPairPartner = value;
      continue;
    }

    if (typeof value === 'number' && Number.isFinite(value)) {
      (out as Record<string, unknown>)[key] = value;
    }
  }

  return out;
}

function withoutKeys(
  aObject: Record<string, unknown>,
  aKnown: ReadonlySet<string>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(aObject)) if (!aKnown.has(key)) out[key] = value;
  return out;
}
