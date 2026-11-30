// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * The constraint set as CSV, for a fab or a teammate.
 *
 * The contract's R3 asks for a CSV round trip that is exact. The columns are a
 * fixed, documented order; a rule that has no value for a column leaves it
 * empty, and an empty cell on import means "inherit", not zero. Lists use `;`
 * inside the cell, so a comma-separated file stays readable in a spreadsheet.
 */
import type { ConstraintProblem, ConstraintRule, ConstraintSet } from './constraint_model.js';
import { parseConstraintSet, serialiseConstraintSet } from './constraint_file.js';

const COLUMNS = [
  'id',
  'name',
  'enabled',
  'priority',
  'scope_kind',
  'scope_value',
  'members',
  'track_width',
  'clearance',
  'diff_pair_gap',
  'diff_pair_uncoupled',
  'target_impedance',
  'length_min',
  'length_max',
  'skew',
  'via_count_max',
  'layers',
  'diff_pair_partner',
  'source',
] as const;

function cell(aValue: string | number | boolean | undefined): string {
  if (aValue === undefined) return '';
  const text = String(aValue);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** The set as CSV text, header included. */
export function constraintSetToCsv(aSet: ConstraintSet): string {
  const lines = [COLUMNS.join(',')];

  for (const rule of aSet.rules) {
    lines.push(
      [
        cell(rule.id),
        cell(rule.name),
        cell(rule.enabled),
        cell(rule.priority),
        cell(rule.scope.kind),
        cell(rule.scope.value),
        cell(rule.members?.join(';')),
        cell(rule.values.trackWidth),
        cell(rule.values.clearance),
        cell(rule.values.diffPairGap),
        cell(rule.values.diffPairUncoupled),
        cell(rule.values.targetImpedance),
        cell(rule.values.lengthMin),
        cell(rule.values.lengthMax),
        cell(rule.values.skew),
        cell(rule.values.viaCountMax),
        cell(rule.values.layers?.join(';')),
        cell(rule.values.diffPairPartner),
        cell(rule.source),
      ].join(','),
    );
  }

  return `${lines.join('\n')}\n`;
}

/** Split one CSV line into fields, honouring quotes. */
function splitCsvLine(aLine: string): string[] {
  const fields: string[] = [];
  let field = '';
  let quoted = false;

  for (let i = 0; i < aLine.length; i++) {
    const ch = aLine[i]!;

    if (quoted) {
      if (ch === '"' && aLine[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      fields.push(field);
      field = '';
    } else field += ch;
  }

  fields.push(field);
  return fields;
}

const numberOrUndefined = (aText: string): number | undefined => {
  const t = aText.trim();
  if (t === '') return undefined;
  const n = Number(t);
  return Number.isFinite(n) ? n : undefined;
};

/** Read a CSV into a set. The same problems a sidecar reports are returned. */
export function constraintSetFromCsv(aText: string): {
  set: ConstraintSet;
  problems: ConstraintProblem[];
} {
  const lines = aText.split(/\r?\n/).filter((line) => line !== '');
  if (lines.length === 0) return { set: { version: 1, rules: [] }, problems: [] };

  const header = splitCsvLine(lines[0]!);
  const index = (aName: string): number => header.indexOf(aName);

  if (index('id') === -1 || index('scope_kind') === -1 || index('scope_value') === -1) {
    return {
      set: { version: 1, rules: [] },
      problems: [{ path: 'csv', message: 'the header needs id, scope_kind and scope_value' }],
    };
  }

  const problems: ConstraintProblem[] = [];
  const rules: ConstraintRule[] = [];

  for (const [i, line] of lines.slice(1).entries()) {
    const fields = splitCsvLine(line);
    const at = (aName: string): string => fields[index(aName)] ?? '';
    const path = `rows[${i + 2}]`;

    const members = at('members');
    const layers = at('layers');
    const source = at('source');

    const rule: ConstraintRule = {
      id: at('id'),
      name: at('name'),
      enabled: at('enabled') === '' ? true : at('enabled') === 'true',
      priority: numberOrUndefined(at('priority')) ?? 0,
      scope: {
        kind: at('scope_kind') as ConstraintRule['scope']['kind'],
        value: at('scope_value'),
      },
      values: {
        ...(numberOrUndefined(at('track_width')) !== undefined
          ? { trackWidth: numberOrUndefined(at('track_width')) }
          : {}),
        ...(numberOrUndefined(at('clearance')) !== undefined
          ? { clearance: numberOrUndefined(at('clearance')) }
          : {}),
        ...(numberOrUndefined(at('diff_pair_gap')) !== undefined
          ? { diffPairGap: numberOrUndefined(at('diff_pair_gap')) }
          : {}),
        ...(numberOrUndefined(at('diff_pair_uncoupled')) !== undefined
          ? { diffPairUncoupled: numberOrUndefined(at('diff_pair_uncoupled')) }
          : {}),
        ...(numberOrUndefined(at('target_impedance')) !== undefined
          ? { targetImpedance: numberOrUndefined(at('target_impedance')) }
          : {}),
        ...(numberOrUndefined(at('length_min')) !== undefined
          ? { lengthMin: numberOrUndefined(at('length_min')) }
          : {}),
        ...(numberOrUndefined(at('length_max')) !== undefined
          ? { lengthMax: numberOrUndefined(at('length_max')) }
          : {}),
        ...(numberOrUndefined(at('skew')) !== undefined
          ? { skew: numberOrUndefined(at('skew')) }
          : {}),
        ...(numberOrUndefined(at('via_count_max')) !== undefined
          ? { viaCountMax: numberOrUndefined(at('via_count_max')) }
          : {}),
        ...(layers !== '' ? { layers: layers.split(';').filter((v) => v !== '') } : {}),
        ...(at('diff_pair_partner') !== '' ? { diffPairPartner: at('diff_pair_partner') } : {}),
      },
      source: source === 'imported' || source === 'preset' ? source : 'user',
    };

    if (members !== '') rule.members = members.split(';').filter((v) => v !== '');
    rules.push(rule);
  }

  // The same validation the sidecar reader runs, via a serialise/parse hop so
  // there is exactly one validator.
  const parsed = parseConstraintSet(serialiseConstraintSet({ version: 1, rules }));
  problems.push(...parsed.problems);
  return { set: { version: 1, rules }, problems };
}
