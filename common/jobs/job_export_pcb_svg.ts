// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * JOB_EXPORT_PCB_SVG (`common/jobs/job_export_pcb_svg.h/.cpp`): the board as
 * SVG, one file with every layer or one file per layer.
 *
 * The base's `plot_drawing_sheet` is turned back **on** here (`m_plotDrawingSheet
 * = true`), the opposite of the Gerber job — a drawing of a board wants its
 * frame. `gen_mode` is `single` in this version; upstream's own TODO is to move
 * it to `multi` for 11.0, and the note is kept so the default is not a surprise.
 */
import { JOB_EXPORT_PCB_PLOT } from './job_export_pcb_plot.js';
import { JobParam } from './job.js';

/** `JOB_EXPORT_PCB_SVG::GEN_MODE`, serialised as `multi` / `single`. */
export type JOB_SVG_GEN_MODE = 'multi' | 'single';

export class JOB_EXPORT_PCB_SVG extends JOB_EXPORT_PCB_PLOT {
  fitPageToBoard = false;
  precision = 4;
  genMode: JOB_SVG_GEN_MODE = 'single';

  constructor() {
    super('svg', 'svg', false);

    this.plotDrawingSheet = true;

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
      'fit_page_to_board',
      () => this.fitPageToBoard,
      (v) => {
        this.fitPageToBoard = v;
      },
      false,
    );
    p(
      'precision',
      () => this.precision,
      (v) => {
        this.precision = v;
      },
      4,
    );
    p(
      'gen_mode',
      () => this.genMode,
      (v) => {
        this.genMode = v;
      },
      'single',
    );
  }

  override GetDefaultDescription(): string {
    return 'Export SVG';
  }
}
