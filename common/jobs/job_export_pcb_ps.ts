// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * JOB_EXPORT_PCB_PS (`common/jobs/job_export_pcb_ps.h/.cpp`): the board as
 * PostScript.
 */
import { JOB_EXPORT_PCB_PLOT, type JOB_PLOT_GEN_MODE } from './job_export_pcb_plot.js';
import { JobParam } from './job.js';

export class JOB_EXPORT_PCB_PS extends JOB_EXPORT_PCB_PLOT {
  genMode: JOB_PLOT_GEN_MODE = 'multi';
  trackWidthCorrection = 0.0;
  xScaleAdjust = 1.0;
  yScaleAdjust = 1.0;
  forceA4 = false;
  useGlobalSettings = true;

  constructor() {
    super('post', 'ps', false);

    this.plotDrawingSheet = false;

    const p = <T>(aPath: string, aGet: () => T, aSet: (v: T) => void, aDefault: T): void => {
      this.params.push(new JobParam<T>(aPath, aGet, aSet, aDefault) as JobParam<unknown>);
    };

    p(
      'scale',
      () => this.scale,
      (v) => {
        this.scale = v;
      },
      1.0,
    );
    p(
      'color_theme',
      () => this.colorTheme,
      (v) => {
        this.colorTheme = v;
      },
      '',
    );
    p(
      'gen_mode',
      () => this.genMode,
      (v) => {
        this.genMode = v;
      },
      'multi',
    );
    p(
      'track_width_correction',
      () => this.trackWidthCorrection,
      (v) => {
        this.trackWidthCorrection = v;
      },
      0.0,
    );
    p(
      'x_scale_factor',
      () => this.xScaleAdjust,
      (v) => {
        this.xScaleAdjust = v;
      },
      1.0,
    );
    p(
      'y_scale_factor',
      () => this.yScaleAdjust,
      (v) => {
        this.yScaleAdjust = v;
      },
      1.0,
    );
    p(
      'force_a4',
      () => this.forceA4,
      (v) => {
        this.forceA4 = v;
      },
      false,
    );
    p(
      'use_global_settings',
      () => this.useGlobalSettings,
      (v) => {
        this.useGlobalSettings = v;
      },
      true,
    );
  }

  override GetDefaultDescription(): string {
    return 'Export Postscript';
  }
}
