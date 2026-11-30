// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * JOB_EXPORT_PCB_IPCD356 (`common/jobs/job_export_pcb_ipcd356.h/.cpp`): the
 * board's IPC-D-356 netlist for bare-board test.
 */
import { JOB } from './job.js';

export class JOB_EXPORT_PCB_IPCD356 extends JOB {
  filename = '';

  constructor() {
    super('ipcd356', false);
  }

  override GetDefaultDescription(): string {
    return 'Export IPC-D-356';
  }
}
