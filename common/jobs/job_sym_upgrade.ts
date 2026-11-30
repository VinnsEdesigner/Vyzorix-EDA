// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * JOB_SYM_UPGRADE (`common/jobs/job_sym_upgrade.h/.cpp`): rewrite a symbol
 * library in the current file format. The fields are CLI arguments, not
 * parameters.
 */
import { JOB } from './job.js';

export class JOB_SYM_UPGRADE extends JOB {
  libraryPath = '';
  outputLibraryPath = '';
  force = false;

  constructor() {
    // `JOB( "symupgrade", false )`.
    super('symupgrade', false);
  }

  /** Upstream inherits `JOB::GetDefaultDescription`, which is empty. */
  override GetDefaultDescription(): string {
    return '';
  }
}
