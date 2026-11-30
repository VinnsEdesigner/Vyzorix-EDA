// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * `common/jobs/job_export_pcb_ipc2581.{h,cpp}`: `JOB_EXPORT_PCB_IPC2581`, the IPC-2581 export's
 * settings, shared by DIALOG_EXPORT_2581 and the jobset runner.
 *
 * The fields and their defaults, and the job's JSON parameters. The enums stay
 * numeric because the export dialog reads them that way; the file spells them as
 * strings (`mm`/`in`, `b`/`c`), so the parameters convert at the boundary.
 */

import { JOB, JobParam } from './job.js';

export enum IPC2581_UNITS {
  INCH,
  MM,
}

export enum IPC2581_VERSION {
  B,
  C,
}

export class JOB_EXPORT_PCB_IPC2581 extends JOB {
  static readonly IPC2581_UNITS = IPC2581_UNITS;
  static readonly IPC2581_VERSION = IPC2581_VERSION;

  m_filename = '';
  m_drawingSheet = '';
  m_variant = '';
  m_units: IPC2581_UNITS = IPC2581_UNITS.MM;
  m_version: IPC2581_VERSION = IPC2581_VERSION.C;
  m_precision = 6;
  m_compress = false;
  m_colInternalId = '';
  m_colMfgPn = '';
  m_colMfg = '';
  m_colDistPn = '';
  m_colDist = '';
  m_bomRev = '';

  constructor() {
    super('ipc2581', false);

    const p = <T>(aPath: string, aGet: () => T, aSet: (v: T) => void, aDefault: T): void => {
      this.params.push(new JobParam<T>(aPath, aGet, aSet, aDefault) as JobParam<unknown>);
    };

    p(
      'drawing_sheet',
      () => this.m_drawingSheet,
      (v) => {
        this.m_drawingSheet = v;
      },
      '',
    );
    p(
      'units',
      () => (this.m_units === IPC2581_UNITS.MM ? 'mm' : 'in'),
      (v) => {
        this.m_units = v === 'in' ? IPC2581_UNITS.INCH : IPC2581_UNITS.MM;
      },
      'mm',
    );
    p(
      'version',
      () => (this.m_version === IPC2581_VERSION.C ? 'c' : 'b'),
      (v) => {
        this.m_version = v === 'b' ? IPC2581_VERSION.B : IPC2581_VERSION.C;
      },
      'c',
    );
    p(
      'precision',
      () => this.m_precision,
      (v) => {
        this.m_precision = v;
      },
      6,
    );
    p(
      'compress',
      () => this.m_compress,
      (v) => {
        this.m_compress = v;
      },
      false,
    );
    p(
      'field_bom_map.internal_id',
      () => this.m_colInternalId,
      (v) => {
        this.m_colInternalId = v;
      },
      '',
    );
    p(
      'field_bom_map.mfg_pn',
      () => this.m_colMfgPn,
      (v) => {
        this.m_colMfgPn = v;
      },
      '',
    );
    p(
      'field_bom_map.mfg',
      () => this.m_colMfg,
      (v) => {
        this.m_colMfg = v;
      },
      '',
    );
    p(
      'field_bom_map.dist_pn',
      () => this.m_colDistPn,
      (v) => {
        this.m_colDistPn = v;
      },
      '',
    );
    p(
      'field_bom_map.dist',
      () => this.m_colDist,
      (v) => {
        this.m_colDist = v;
      },
      '',
    );
    p(
      'bom_rev',
      () => this.m_bomRev,
      (v) => {
        this.m_bomRev = v;
      },
      '',
    );
    p(
      'variant',
      () => this.m_variant,
      (v) => {
        this.m_variant = v;
      },
      '',
    );
  }

  override GetDefaultDescription(): string {
    return 'Export IPC-2581';
  }

  GetSettingsDialogTitle(): string {
    return 'Export IPC-2581 Job Settings';
  }
}
