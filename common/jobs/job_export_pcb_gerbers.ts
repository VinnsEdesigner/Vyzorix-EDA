// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * JOB_EXPORT_PCB_GERBERS (`common/jobs/job_export_pcb_gerbers.h/.cpp`): the
 * whole Gerber set — one file per layer, plus the `.gbrjob` that describes them.
 */
import { JOB_EXPORT_PCB_GERBER } from './job_export_pcb_gerber.js';
import { JobParam } from './job.js';

export class JOB_EXPORT_PCB_GERBERS extends JOB_EXPORT_PCB_GERBER {
  /** `m_useBoardPlotParams` is a member upstream, not a stored parameter. */
  useBoardPlotParams = false;
  createJobsFile = true;

  constructor() {
    super('gerbers');

    this.params.push(
      new JobParam<boolean>(
        'create_gerber_job_file',
        () => this.createJobsFile,
        (v) => {
          this.createJobsFile = v;
        },
        true,
      ) as JobParam<unknown>,
    );
  }

  override GetDefaultDescription(): string {
    return 'Export Gerbers';
  }
}
