// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * JOB_SCH_UPGRADE (`common/jobs/job_sch_upgrade.h/.cpp`): rewrite a schematic
 * in the current file format. `m_filename` and `m_force` are CLI arguments, not
 * parameters.
 */
import { JOB } from './job.js';

export class JOB_SCH_UPGRADE extends JOB {
  filename = '';
  force = false;

  constructor() {
    // `JOB( "upgrade", false )`.
    super('upgrade', false);
  }

  /** Upstream inherits `JOB::GetDefaultDescription`, which is empty. */
  override GetDefaultDescription(): string {
    return '';
  }
}
