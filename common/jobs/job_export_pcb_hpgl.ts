// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * JOB_EXPORT_PCB_HPGL (`common/jobs/job_export_pcb_hpgl.h/.cpp`): the board as
 * HPGL. The smallest job in the family — it adds no parameter of its own, only
 * the format, which is why it is four lines of class and one registration.
 */
import { JOB_EXPORT_PCB_PLOT } from './job_export_pcb_plot.js';

export class JOB_EXPORT_PCB_HPGL extends JOB_EXPORT_PCB_PLOT {
  constructor() {
    super('hpgl', 'hpgl', false);
  }

  override GetDefaultDescription(): string {
    return 'Export HPGL';
  }
}
