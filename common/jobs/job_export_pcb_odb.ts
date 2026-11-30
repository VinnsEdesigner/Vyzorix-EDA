// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * `common/jobs/job_export_pcb_odb.{h,cpp}`: `JOB_EXPORT_PCB_ODB`, the ODB++ export's settings.
 *
 * The fields and their defaults, and the job's JSON parameters. The enums stay
 * numeric for the dialog; the file spells them as strings.
 */

import { JOB, JobParam } from './job.js';

export enum ODB_UNITS {
  MM,
  INCH, // Do not use IN: it conflicts with a Windows header
}

export enum ODB_COMPRESSION {
  NONE,
  ZIP,
  TGZ,
}

export class JOB_EXPORT_PCB_ODB extends JOB {
  static readonly ODB_UNITS = ODB_UNITS;
  static readonly ODB_COMPRESSION = ODB_COMPRESSION;

  m_filename = '';
  m_drawingSheet = '';
  m_variant = '';
  m_units: ODB_UNITS = ODB_UNITS.MM;
  m_precision = 4;
  m_compressionMode: ODB_COMPRESSION = ODB_COMPRESSION.ZIP;
  m_checkZonesBeforeExport = false;
  /** `SetConfiguredOutputPath` / `GetFullOutputPath`: project-relative here. */
  m_outputPath = '';

  constructor() {
    super('odb', false);

    const p = <T>(aPath: string, aGet: () => T, aSet: (v: T) => void, aDefault: T): void => {
      this.params.push(new JobParam<T>(aPath, aGet, aSet, aDefault) as JobParam<unknown>);
    };

    const compressionName = (v: ODB_COMPRESSION): string =>
      v === ODB_COMPRESSION.ZIP ? 'zip' : v === ODB_COMPRESSION.TGZ ? 'tgz' : 'none';
    const compressionFrom = (v: string): ODB_COMPRESSION =>
      v === 'zip' ? ODB_COMPRESSION.ZIP : v === 'tgz' ? ODB_COMPRESSION.TGZ : ODB_COMPRESSION.NONE;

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
      () => (this.m_units === ODB_UNITS.MM ? 'mm' : 'in'),
      (v) => {
        this.m_units = v === 'in' ? ODB_UNITS.INCH : ODB_UNITS.MM;
      },
      'mm',
    );
    p(
      'precision',
      () => this.m_precision,
      (v) => {
        this.m_precision = v;
      },
      4,
    );
    p(
      'compression',
      () => compressionName(this.m_compressionMode),
      (v) => {
        this.m_compressionMode = compressionFrom(v);
      },
      'zip',
    );
    p(
      'variant',
      () => this.m_variant,
      (v) => {
        this.m_variant = v;
      },
      '',
    );
    p(
      'check_zones',
      () => this.m_checkZonesBeforeExport,
      (v) => {
        this.m_checkZonesBeforeExport = v;
      },
      false,
    );
  }

  override GetDefaultDescription(): string {
    return 'Export ODB++';
  }

  GetSettingsDialogTitle(): string {
    return 'Export ODB++ Job Settings';
  }
}
