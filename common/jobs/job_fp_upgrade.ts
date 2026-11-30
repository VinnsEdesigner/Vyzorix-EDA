// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * JOB_FP_UPGRADE (`common/jobs/job_fp_upgrade.h/.cpp`): rewrite a footprint
 * library in the current file format.
 *
 * The three fields are not parameters upstream — the CLI sets them — so a job
 * of this type serialises only the base `JOB` keys. It is a command, not a
 * jobset entry.
 */
import { JOB } from './job.js';

export class JOB_FP_UPGRADE extends JOB {
  libraryPath = '';
  outputLibraryPath = '';
  force = false;

  constructor() {
    // `JOB( "fpupgrade", true )`.
    super('fpupgrade', true);
  }

  /** Upstream inherits `JOB::GetDefaultDescription`, which is empty. */
  override GetDefaultDescription(): string {
    return '';
  }
}
