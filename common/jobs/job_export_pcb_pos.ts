// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * JOB_EXPORT_PCB_POS (`common/jobs/job_export_pcb_pos.h/.cpp`): the position
 * file's settings — the enums the Component Placement dialog reads, the JSON
 * parameters a `.kicad_jobset` stores, and `FormatSupportsFilter`.
 *
 * The *run* is not here: producing the file needs a board and a place-file
 * writer, which live in the engine. This is what the job says to do; the
 * executor does it.
 */

import { CsvFileExtension } from '../wildcards_and_files_ext.js';
import { JOB, JobParam } from './job.js';

export class JOB_EXPORT_PCB_POS extends JOB {
  static readonly FORMAT = {
    ASCII: 0,
    CSV: 1,
    GERBER: 2,
  } as const;

  static readonly FILTER = {
    SMD_ONLY: 0,
    EXCLUDE_TH: 1,
    EXCLUDE_DNP: 2,
    EXCLUDE_BOM: 3,
  } as const;

  /** `JOB_EXPORT_PCB_POS::SIDE`, serialised as `front` / `back` / `both`. */
  static readonly SIDE = { FRONT: 'front', BACK: 'back', BOTH: 'both' } as const;

  /** `JOB_EXPORT_PCB_POS::UNITS`, serialised as `in` / `mm`. */
  static readonly UNITS = { INCH: 'in', MM: 'mm' } as const;

  /**
   * The constructor's defaults, in its order
   * (`job_export_pcb_pos.cpp`: use_drill_place_file_origin … variant).
   */
  useDrillPlaceFileOrigin = true;
  smdOnly = false;
  excludeFootprintsWithTh = false;
  excludeDNP = false;
  excludeBOM = false;
  negateBottomX = false;
  singleFile = false;
  gerberBoardEdge = true;
  side: JOB_EXPORT_PCB_POS_SIDE = JOB_EXPORT_PCB_POS.SIDE.BOTH;
  units: JOB_EXPORT_PCB_POS_UNITS = JOB_EXPORT_PCB_POS.UNITS.MM;
  format: JOB_EXPORT_PCB_POS_FORMAT = JOB_EXPORT_PCB_POS.FORMAT.ASCII;
  variant = '';

  constructor() {
    super('pos');

    const param = <T>(aPath: string, aGet: () => T, aSet: (v: T) => void, aDefault: T): void => {
      this.params.push(new JobParam<T>(aPath, aGet, aSet, aDefault) as JobParam<unknown>);
    };

    param(
      'use_drill_place_file_origin',
      () => this.useDrillPlaceFileOrigin,
      (v) => {
        this.useDrillPlaceFileOrigin = v;
      },
      true,
    );
    param(
      'smd_only',
      () => this.smdOnly,
      (v) => {
        this.smdOnly = v;
      },
      false,
    );
    param(
      'exclude_footprints_with_th',
      () => this.excludeFootprintsWithTh,
      (v) => {
        this.excludeFootprintsWithTh = v;
      },
      false,
    );
    param(
      'exclude_dnp',
      () => this.excludeDNP,
      (v) => {
        this.excludeDNP = v;
      },
      false,
    );
    param(
      'exclude_bom',
      () => this.excludeBOM,
      (v) => {
        this.excludeBOM = v;
      },
      false,
    );
    param(
      'negate_bottom_x',
      () => this.negateBottomX,
      (v) => {
        this.negateBottomX = v;
      },
      false,
    );
    param(
      'single_file',
      () => this.singleFile,
      (v) => {
        this.singleFile = v;
      },
      false,
    );
    param(
      'gerber_board_edge',
      () => this.gerberBoardEdge,
      (v) => {
        this.gerberBoardEdge = v;
      },
      true,
    );
    param(
      'side',
      () => this.side,
      (v) => {
        this.side = v;
      },
      JOB_EXPORT_PCB_POS.SIDE.BOTH,
    );
    param(
      'units',
      () => this.units,
      (v) => {
        this.units = v;
      },
      JOB_EXPORT_PCB_POS.UNITS.MM,
    );
    param(
      'format',
      () => this.format,
      (v) => {
        this.format = v;
      },
      JOB_EXPORT_PCB_POS.FORMAT.ASCII,
    );
    param(
      'variant',
      () => this.variant,
      (v) => {
        this.variant = v;
      },
      '',
    );
  }

  /** `JOB_EXPORT_PCB_POS::GetDefaultDescription`. */
  override GetDefaultDescription(): string {
    return 'Export position data';
  }

  /**
   * `SetDefaultOutputPath`: the name the file gets when a jobset does not name
   * one, by format — `.pos`, `.csv` or `.gbr`.
   */
  SetDefaultOutputPath(aReferenceName: string): void {
    const base = aReferenceName.replace(/\.[^./]*$/, '');
    const extension =
      this.format === JOB_EXPORT_PCB_POS.FORMAT.CSV
        ? CsvFileExtension
        : this.format === JOB_EXPORT_PCB_POS.FORMAT.GERBER
          ? 'gbr'
          : 'pos';

    this.SetConfiguredOutputPath(`${base}.${extension}`);
  }

  /**
   * Whether a footprint filter applies to an output format.
   *
   * Gerber X3 records each footprint's mount type, so the pad technology
   * filters are left to the consumer of the file.
   */
  static FormatSupportsFilter(
    aFormat: JOB_EXPORT_PCB_POS_FORMAT,
    aFilter: JOB_EXPORT_PCB_POS_FILTER,
  ): boolean {
    if (aFormat !== JOB_EXPORT_PCB_POS.FORMAT.GERBER) return true;

    // Gerber X3 records each footprint's mount type, so the pad technology filters are left to
    // the consumer of the file
    switch (aFilter) {
      case JOB_EXPORT_PCB_POS.FILTER.SMD_ONLY:
      case JOB_EXPORT_PCB_POS.FILTER.EXCLUDE_TH:
        return false;
      case JOB_EXPORT_PCB_POS.FILTER.EXCLUDE_DNP:
      case JOB_EXPORT_PCB_POS.FILTER.EXCLUDE_BOM:
        return true;
    }

    return true;
  }
}

export type JOB_EXPORT_PCB_POS_FORMAT =
  (typeof JOB_EXPORT_PCB_POS.FORMAT)[keyof typeof JOB_EXPORT_PCB_POS.FORMAT];
export type JOB_EXPORT_PCB_POS_SIDE =
  (typeof JOB_EXPORT_PCB_POS.SIDE)[keyof typeof JOB_EXPORT_PCB_POS.SIDE];
export type JOB_EXPORT_PCB_POS_UNITS =
  (typeof JOB_EXPORT_PCB_POS.UNITS)[keyof typeof JOB_EXPORT_PCB_POS.UNITS];
export type JOB_EXPORT_PCB_POS_FILTER =
  (typeof JOB_EXPORT_PCB_POS.FILTER)[keyof typeof JOB_EXPORT_PCB_POS.FILTER];
