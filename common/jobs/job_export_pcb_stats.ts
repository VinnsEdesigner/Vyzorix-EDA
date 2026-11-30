// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * JOB_EXPORT_PCB_STATS (`common/jobs/job_export_pcb_stats.h/.cpp`): the board
 * statistics report — counts, areas and drill totals, as text or as JSON.
 *
 * The default output name is `<board>_statistics`, deliberately not `<board>`:
 * upstream's comment says why, and it is a real hazard — a statistics run that
 * overwrote the ERC/DRC report or a JSON export would be a silent loss of work.
 */
import { JOB, JobParam } from './job.js';

/** `JOB_EXPORT_PCB_STATS::OUTPUT_FORMAT`, serialised as `report` / `json`. */
export type JOB_STATS_FORMAT = 'report' | 'json';
/** `JOB_EXPORT_PCB_STATS::UNITS`, serialised as `in` / `mm`. */
export type JOB_STATS_UNITS = 'in' | 'mm';

export class JOB_EXPORT_PCB_STATS extends JOB {
  filename = '';
  format: JOB_STATS_FORMAT = 'report';
  units: JOB_STATS_UNITS = 'mm';
  excludeFootprintsWithoutPads = false;
  subtractHolesFromBoardArea = false;
  subtractHolesFromCopperAreas = false;

  constructor() {
    super('stats', false);

    const p = <T>(aPath: string, aGet: () => T, aSet: (v: T) => void, aDefault: T): void => {
      this.params.push(new JobParam<T>(aPath, aGet, aSet, aDefault) as JobParam<unknown>);
    };

    p(
      'output_format',
      () => this.format,
      (v) => {
        this.format = v;
      },
      'report',
    );
    p(
      'units',
      () => this.units,
      (v) => {
        this.units = v;
      },
      'mm',
    );
    p(
      'exclude_footprints_without_pads',
      () => this.excludeFootprintsWithoutPads,
      (v) => {
        this.excludeFootprintsWithoutPads = v;
      },
      false,
    );
    p(
      'subtract_holes_from_board',
      () => this.subtractHolesFromBoardArea,
      (v) => {
        this.subtractHolesFromBoardArea = v;
      },
      false,
    );
    p(
      'subtract_holes_from_copper',
      () => this.subtractHolesFromCopperAreas,
      (v) => {
        this.subtractHolesFromCopperAreas = v;
      },
      false,
    );
  }

  override GetDefaultDescription(): string {
    return 'Export board statistics';
  }

  /**
   * `SetDefaultOutputPath`: `<name>_statistics.<rpt|json>`.
   *
   * The suffix is the point — see the header note.
   */
  SetDefaultOutputPath(aReferenceName: string): void {
    const base = aReferenceName.replace(/\.[^./]*$/, '');
    this.SetConfiguredOutputPath(`${base}_statistics.${this.format === 'json' ? 'json' : 'rpt'}`);
  }
}
