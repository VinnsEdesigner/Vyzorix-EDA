// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * BOM export. Counterpart: the Symbol Fields Table's export
 * (`eeschema/dialogs/dialog_symbol_fields_table.cpp` — KiCad's Tools >
 * Generate Bill of Materials) with its default "Grouped By Value" preset:
 * symbols collect across every sheet, power symbols and excluded parts drop
 * out, the rest group by the chosen fields (Value + Footprint by default),
 * and each group emits one row with its sorted references and quantity.
 */

import type { Schematic, SchSymbol } from '../types.js';

/** One output row: the grouped references plus the group's field values. */
export interface BomRow {
  /** Sorted, comma-joined references, e.g. "C1,C3,C10". */
  refs: string;
  /** Distinct references in the group (multi-unit symbols count once). */
  qty: number;
  /** Field values by field name (from the group's first symbol). */
  fields: Record<string, string>;
  /** True when every symbol in the group is marked Do Not Populate. */
  dnp: boolean;
}

export interface BomOptions {
  /** Group symbols with equal values of these fields into one row. */
  groupBy: readonly string[];
  /** Include symbols marked Do Not Populate (as flagged rows). */
  includeDNP: boolean;
  /** Include symbols marked "exclude from BOM" (BOM_PRESET
   *  includeExcludedFromBOM); default false. */
  includeExcludedFromBom?: boolean;
}

export const DEFAULT_BOM_OPTIONS: BomOptions = {
  groupBy: ['Value', 'Footprint'],
  includeDNP: false,
};

const fieldOf = (s: SchSymbol, key: string): string =>
  s.fields.find((f) => f.key === key)?.value ?? '';

/** Natural reference compare: R2 before R10, C before R by prefix. */
export function compareRefs(a: string, b: string): number {
  const m = /^([^\d]*)(\d*)/;
  const [, ap = '', an = ''] = a.match(m) ?? [];
  const [, bp = '', bn = ''] = b.match(m) ?? [];
  if (ap !== bp) return ap < bp ? -1 : 1;
  const ai = an === '' ? -1 : Number(an);
  const bi = bn === '' ? -1 : Number(bn);
  return ai - bi || (a < b ? -1 : a > b ? 1 : 0);
}

/**
 * Collect and group the BOM rows over the given documents (one per sheet
 * file — pass every sheet of the project for a full hierarchy BOM).
 */
export function buildBom(
  docs: readonly Schematic[],
  opts: BomOptions = DEFAULT_BOM_OPTIONS,
): BomRow[] {
  // Reference -> its symbols (multi-unit parts share one reference).
  interface Part {
    ref: string;
    sym: SchSymbol;
    dnp: boolean;
  }
  const byRef = new Map<string, Part>();
  for (const doc of docs) {
    for (const sym of doc.symbols) {
      const ref = fieldOf(sym, 'Reference');
      // Power symbols (#PWR…) never list; excluded-from-BOM parts only when
      // the preset asks for them.
      if (!ref || ref.startsWith('#') || (!sym.inBom && !opts.includeExcludedFromBom)) continue;
      if (sym.dnp && !opts.includeDNP) continue;
      const cur = byRef.get(ref);
      if (!cur) byRef.set(ref, { ref, sym, dnp: sym.dnp });
      // A reference is DNP only if every unit carrying it is DNP.
      else cur.dnp &&= sym.dnp;
    }
  }

  // Group by the requested field values (plus the DNP flag, so populated and
  // DNP parts of the same value never merge into one row).
  const groups = new Map<string, { refs: string[]; sym: SchSymbol; dnp: boolean }>();
  for (const part of byRef.values()) {
    const key = `${opts.groupBy.map((f) => fieldOf(part.sym, f)).join('\u0000')}\u0000${part.dnp}`;
    const g = groups.get(key);
    if (g) g.refs.push(part.ref);
    else groups.set(key, { refs: [part.ref], sym: part.sym, dnp: part.dnp });
  }

  const rows: BomRow[] = [];
  for (const g of groups.values()) {
    g.refs.sort(compareRefs);
    const fields: Record<string, string> = {};
    for (const f of g.sym.fields) fields[f.key] = f.value;
    rows.push({ refs: g.refs.join(','), qty: g.refs.length, fields, dnp: g.dnp });
  }
  // Stable output order: by first reference.
  rows.sort((a, b) => compareRefs(a.refs.split(',')[0]!, b.refs.split(',')[0]!));
  return rows;
}

/** Field names present anywhere in the documents' symbols (column choices). */
export function bomFieldNames(docs: readonly Schematic[]): string[] {
  const names = new Set<string>(['Reference', 'Value', 'Footprint', 'Datasheet']);
  for (const doc of docs) {
    for (const sym of doc.symbols) {
      for (const f of sym.fields) if (f.key) names.add(f.key);
    }
  }
  return [...names];
}

/** Output formatting (BOM_FMT_PRESET slice consumed by the export). */
export interface BomOutputFormat {
  fieldDelimiter: string;
  stringDelimiter: string;
  refDelimiter: string;
  refRangeDelimiter: string;
  keepTabs: boolean;
  keepLineBreaks: boolean;
}

/** An output column: a field name (or `${...}` virtual) and its header label. */
export interface BomColumn {
  name: string;
  label: string;
}

/** SCH_REFERENCE_LIST::Shorthand — join references with `refDelimiter`,
 *  collapsing runs of ≥3 consecutive numbers into `R1<range>R4` when a range
 *  delimiter is set (runs of 2 always list both). */
export function refsShorthand(
  refs: readonly string[],
  refDelimiter: string,
  refRangeDelimiter: string,
): string {
  const parse = (r: string): { prefix: string; num: number } => {
    const m = /^(.*?)(\d+)$/.exec(r);
    return m ? { prefix: m[1]!, num: Number(m[2]) } : { prefix: r, num: Number.NaN };
  };
  const parts: string[] = [];
  let i = 0;
  while (i < refs.length) {
    const a = parse(refs[i]!);
    let range = 1;
    while (
      i + range < refs.length &&
      parse(refs[i + range]!).prefix === a.prefix &&
      parse(refs[i + range]!).num === a.num + range
    ) {
      range++;
      if (range === 2 && refRangeDelimiter === '') break;
    }
    if (range === 1) parts.push(refs[i]!);
    else if (range === 2 || refRangeDelimiter === '')
      parts.push(refs[i]! + refDelimiter + refs[i + 1]!);
    else parts.push(refs[i]! + refRangeDelimiter + refs[i + range - 1]!);
    i += range;
  }
  return parts.join(refDelimiter);
}

/**
 * Serialize rows in a BOM output format
 * (FIELDS_EDITOR_GRID_DATA_MODEL::Export): every field wrapped in the string
 * delimiter (occurrences doubled), tabs/line breaks stripped unless kept,
 * columns joined by the field delimiter, headers from the column labels.
 */
export function bomToDelimited(
  rows: readonly BomRow[],
  columns: readonly BomColumn[],
  fmt: BomOutputFormat,
): string {
  const formatField = (value: string, last: boolean): string => {
    let v = value;
    if (!fmt.keepLineBreaks) v = v.replace(/[\r\n]/g, '');
    if (!fmt.keepTabs) v = v.replace(/\t/g, '');
    if (fmt.stringDelimiter !== '')
      v = v.split(fmt.stringDelimiter).join(fmt.stringDelimiter + fmt.stringDelimiter);
    return fmt.stringDelimiter + v + fmt.stringDelimiter + (last ? '\n' : fmt.fieldDelimiter);
  };
  const cell = (row: BomRow, name: string): string => {
    if (name === 'Reference')
      return refsShorthand(row.refs.split(','), fmt.refDelimiter, fmt.refRangeDelimiter);
    if (name === '${QUANTITY}' || name === 'Qty') return String(row.qty);
    if (name === '${DNP}' || name === 'DNP') return row.dnp ? 'DNP' : '';
    if (name.startsWith('${')) return ''; // virtual columns our model lacks
    return row.fields[name] ?? '';
  };
  let out = '';
  columns.forEach((c, k) => {
    out += formatField(c.label, k === columns.length - 1);
  });
  for (const row of rows) {
    columns.forEach((c, k) => {
      out += formatField(cell(row, c.name), k === columns.length - 1);
    });
  }
  return out;
}

/** Serialize rows to CSV (RFC-4180 quoting), with Refs/Qty/DNP built-ins. */
export function bomToCsv(rows: readonly BomRow[], columns: readonly string[]): string {
  const quote = (v: string): string => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const cell = (row: BomRow, col: string): string => {
    if (col === 'Reference') return row.refs;
    if (col === 'Qty') return String(row.qty);
    if (col === 'DNP') return row.dnp ? 'DNP' : '';
    return row.fields[col] ?? '';
  };
  const lines = [columns.map(quote).join(',')];
  for (const row of rows) lines.push(columns.map((c) => quote(cell(row, c))).join(','));
  return `${lines.join('\n')}\n`;
}
