// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * JOB_RC (`common/jobs/job_rc.h/.cpp`): the settings an ERC or DRC run shares —
 * the units the report is written in, the severities it includes, the report
 * format, and whether a violation fails the job.
 *
 * `m_severity` is a `RPT_SEVERITY` bitmask, serialised as a number: the real
 * jobset at `qa/data/pcbnew/issue24474` carries `32` for errors and `16` for
 * warnings, and the constructor's default is both (`ERROR | WARNING`).
 */
import { RPT_SEVERITY_ERROR, RPT_SEVERITY_WARNING } from '../reporter.js';
import { JOB, JobParam } from './job.js';

/** `JOB_RC::UNITS`, serialised as `in` / `mm` / `mils`. */
export type JOB_RC_UNITS = 'in' | 'mm' | 'mils';

/** `JOB_RC::OUTPUT_FORMAT`, serialised as `report` / `json`. */
export type JOB_RC_FORMAT = 'report' | 'json';

export abstract class JOB_RC extends JOB {
  units: JOB_RC_UNITS = 'mm';
  severity = RPT_SEVERITY_ERROR | RPT_SEVERITY_WARNING;
  format: JOB_RC_FORMAT = 'report';
  failOnError = true;

  constructor(aType: string) {
    super(aType, false);

    const p = <T>(aPath: string, aGet: () => T, aSet: (v: T) => void, aDefault: T): void => {
      this.params.push(new JobParam<T>(aPath, aGet, aSet, aDefault) as JobParam<unknown>);
    };

    p(
      'units',
      () => this.units,
      (v) => {
        this.units = v;
      },
      'mm' as JOB_RC_UNITS,
    );
    p(
      'severity',
      () => this.severity,
      (v) => {
        this.severity = v;
      },
      RPT_SEVERITY_ERROR | RPT_SEVERITY_WARNING,
    );
    p(
      'format',
      () => this.format,
      (v) => {
        this.format = v;
      },
      'report' as JOB_RC_FORMAT,
    );
    p(
      'fail_on_error',
      () => this.failOnError,
      (v) => {
        this.failOnError = v;
      },
      true,
    );
  }
}
