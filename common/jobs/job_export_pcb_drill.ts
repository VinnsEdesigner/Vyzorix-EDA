// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * JOB_EXPORT_PCB_DRILL (`common/jobs/job_export_pcb_drill.h/.cpp`): the drill
 * files, their map and their report.
 *
 * Note the dotted keys (`excellon.mirror_y`, …): upstream writes them as flat
 * JSON keys with a dot in the name, because `JOB_PARAM::ToJson` is
 * `j[m_jsonPath] = value`. Nesting them here would make the file unreadable to
 * KiCad, so they stay flat.
 *
 * `JOB( "drill", true )` — a drill run writes a directory, not one file.
 */
import { JOB, JobParam } from './job.js';

/** `DRILL_FORMAT`, `DRILL_ORIGIN`, `DRILL_UNITS`, `ZEROS_FORMAT`, `MAP_FORMAT`. */
export type JOB_DRILL_FORMAT = 'excellon' | 'gerber';
export type JOB_DRILL_ORIGIN = 'abs' | 'plot';
export type JOB_DRILL_UNITS = 'in' | 'mm';
export type JOB_DRILL_ZEROS = 'decimal' | 'surpress_leading' | 'surpress_trailing' | 'keep_zeros';
export type JOB_DRILL_MAP_FORMAT = 'dxf' | 'gerberx2' | 'pdf' | 'postscript' | 'svg';

export class JOB_EXPORT_PCB_DRILL extends JOB {
  filename = '';

  excellonMirrorY = false;
  excellonMinimalHeader = false;
  excellonCombinePTHNPTH = true;
  excellonOvalDrillRoute = false;

  format: JOB_DRILL_FORMAT = 'excellon';
  drillOrigin: JOB_DRILL_ORIGIN = 'abs';
  units: JOB_DRILL_UNITS = 'in';
  zeroFormat: JOB_DRILL_ZEROS = 'decimal';
  mapFormat: JOB_DRILL_MAP_FORMAT = 'pdf';
  gerberPrecision = 5;

  generateMap = false;
  generateTenting = false;
  generateReport = false;
  reportPath = '';

  constructor() {
    super('drill', true);

    const p = <T>(aPath: string, aGet: () => T, aSet: (v: T) => void, aDefault: T): void => {
      this.params.push(new JobParam<T>(aPath, aGet, aSet, aDefault) as JobParam<unknown>);
    };

    p(
      'excellon.mirror_y',
      () => this.excellonMirrorY,
      (v) => {
        this.excellonMirrorY = v;
      },
      false,
    );
    p(
      'excellon.minimal_header',
      () => this.excellonMinimalHeader,
      (v) => {
        this.excellonMinimalHeader = v;
      },
      false,
    );
    p(
      'excellon.combine_pth_npth',
      () => this.excellonCombinePTHNPTH,
      (v) => {
        this.excellonCombinePTHNPTH = v;
      },
      true,
    );
    p(
      'excellon.oval_drill_route',
      () => this.excellonOvalDrillRoute,
      (v) => {
        this.excellonOvalDrillRoute = v;
      },
      false,
    );
    p(
      'format',
      () => this.format,
      (v) => {
        this.format = v;
      },
      'excellon',
    );
    p(
      'drill_origin',
      () => this.drillOrigin,
      (v) => {
        this.drillOrigin = v;
      },
      'abs',
    );
    p(
      'units',
      () => this.units,
      (v) => {
        this.units = v;
      },
      'in',
    );
    p(
      'zero_format',
      () => this.zeroFormat,
      (v) => {
        this.zeroFormat = v;
      },
      'decimal',
    );
    p(
      'generate_map',
      () => this.generateMap,
      (v) => {
        this.generateMap = v;
      },
      false,
    );
    p(
      'generate_tenting',
      () => this.generateTenting,
      (v) => {
        this.generateTenting = v;
      },
      false,
    );
    p(
      'map_format',
      () => this.mapFormat,
      (v) => {
        this.mapFormat = v;
      },
      'pdf',
    );
    p(
      'gerber_precision',
      () => this.gerberPrecision,
      (v) => {
        this.gerberPrecision = v;
      },
      5,
    );
    p(
      'generate_report',
      () => this.generateReport,
      (v) => {
        this.generateReport = v;
      },
      false,
    );
    p(
      'report_filename',
      () => this.reportPath,
      (v) => {
        this.reportPath = v;
      },
      '',
    );
  }

  override GetDefaultDescription(): string {
    return 'Export drill data';
  }
}
