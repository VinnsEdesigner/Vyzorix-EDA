// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * JOB_SCH_ERC (`common/jobs/job_sch_erc.h/.cpp`): the electrical rules check
 * job. It is `JOB_RC` with the type `erc`; the registry name is `sch_erc`.
 */
import { JOB_RC } from './job_rc.js';

export class JOB_SCH_ERC extends JOB_RC {
  constructor() {
    super('erc');
  }

  override GetDefaultDescription(): string {
    return 'Perform ERC';
  }
}
