// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * JOB_EXPORT_SCH_BOM (`common/jobs/job_export_sch_bom.h/.cpp`): the bill of
 * materials' settings — the columns, the delimiters, the grouping and the
 * presets a `.kicad_jobset` stores for a schematic.
 *
 * The *run* is not here: producing the CSV needs a live `SCHEMATIC` and the
 * Symbol Fields Table's data model, which live in the engine. This is what the
 * job says to do; the executor does it.
 *
 * `m_filename` is not a parameter upstream, and is not one here: the document is
 * the session, not a setting, so a jobset cannot point a BOM at another file.
 */
import { JOB, JobParam, JobParamList } from './job.js';

export class JOB_EXPORT_SCH_BOM extends JOB {
  /** `m_bomPresetName`: a preset the project or the built-ins carry. */
  bomPresetName = '';
  /** `m_bomFmtPresetName`: a formatting preset (CSV, TSV, Semicolons). */
  bomFmtPresetName = '';

  fieldDelimiter = '';
  stringDelimiter = '';
  refDelimiter = '';
  refRangeDelimiter = '';
  keepTabs = false;
  keepLineBreaks = false;

  fieldsOrdered: string[] = [];
  fieldsLabels: string[] = [];
  fieldsGroupBy: string[] = [];
  sortField = '';
  sortAsc = true;
  filterString = '';
  excludeDNP = false;
  groupSymbols = true;

  /** Variant names to export. Empty means the default variant only. */
  variantNames: string[] = [];

  constructor() {
    super('bom', false);

    const p = <T>(aPath: string, aGet: () => T, aSet: (v: T) => void, aDefault: T): void => {
      this.params.push(new JobParam<T>(aPath, aGet, aSet, aDefault) as JobParam<unknown>);
    };
    const list = (aPath: string, aGet: () => string[], aSet: (v: string[]) => void): void => {
      this.params.push(
        new JobParamList<string>(aPath, aGet, aSet, []) as JobParamList<unknown>,
      );
    };

    p(
      'field_delimiter',
      () => this.fieldDelimiter,
      (v) => {
        this.fieldDelimiter = v;
      },
      '',
    );
    p(
      'string_delimiter',
      () => this.stringDelimiter,
      (v) => {
        this.stringDelimiter = v;
      },
      '',
    );
    p(
      'ref_delimiter',
      () => this.refDelimiter,
      (v) => {
        this.refDelimiter = v;
      },
      '',
    );
    p(
      'ref_range_delimiter',
      () => this.refRangeDelimiter,
      (v) => {
        this.refRangeDelimiter = v;
      },
      '',
    );
    p(
      'keep_tabs',
      () => this.keepTabs,
      (v) => {
        this.keepTabs = v;
      },
      false,
    );
    p(
      'keep_line_breaks',
      () => this.keepLineBreaks,
      (v) => {
        this.keepLineBreaks = v;
      },
      false,
    );
    list(
      'fields_ordered',
      () => this.fieldsOrdered,
      (v) => {
        this.fieldsOrdered = v;
      },
    );
    list(
      'fields_labels',
      () => this.fieldsLabels,
      (v) => {
        this.fieldsLabels = v;
      },
    );
    list(
      'fields_group_by',
      () => this.fieldsGroupBy,
      (v) => {
        this.fieldsGroupBy = v;
      },
    );
    p(
      'sort_field',
      () => this.sortField,
      (v) => {
        this.sortField = v;
      },
      '',
    );
    p(
      'sort_asc',
      () => this.sortAsc,
      (v) => {
        this.sortAsc = v;
      },
      true,
    );
    p(
      'filter_string',
      () => this.filterString,
      (v) => {
        this.filterString = v;
      },
      '',
    );
    p(
      'exclude_dnp',
      () => this.excludeDNP,
      (v) => {
        this.excludeDNP = v;
      },
      false,
    );
    p(
      'group_symbols',
      () => this.groupSymbols,
      (v) => {
        this.groupSymbols = v;
      },
      true,
    );
    p(
      'bom_preset_name',
      () => this.bomPresetName,
      (v) => {
        this.bomPresetName = v;
      },
      '',
    );
    p(
      'bom_format_preset_name',
      () => this.bomFmtPresetName,
      (v) => {
        this.bomFmtPresetName = v;
      },
      '',
    );
    list(
      'variant_names',
      () => this.variantNames,
      (v) => {
        this.variantNames = v;
      },
    );
  }

  /** `JOB_EXPORT_SCH_BOM::GetSelectedVariant`: the first entry, or empty. */
  GetSelectedVariant(): string {
    return this.variantNames[0] ?? '';
  }

  /** `JOB_EXPORT_SCH_BOM::SetSelectedVariant`: replaces the list so it cannot grow. */
  SetSelectedVariant(aVariant: string): void {
    this.variantNames = aVariant === '' ? [] : [aVariant];
  }

  /** `JOB_EXPORT_SCH_BOM::GetDefaultDescription`. */
  override GetDefaultDescription(): string {
    return 'Generate bill of materials';
  }
}
