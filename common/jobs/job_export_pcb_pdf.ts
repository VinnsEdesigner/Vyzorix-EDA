// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * JOB_EXPORT_PCB_PDF (`common/jobs/job_export_pcb_pdf.h/.cpp`): the board as
 * PDF — one page per layer, or all layers on one page.
 */
import { JOB_EXPORT_PCB_PLOT, type JOB_PLOT_GEN_MODE } from './job_export_pcb_plot.js';
import { JobParam } from './job.js';

export class JOB_EXPORT_PCB_PDF extends JOB_EXPORT_PCB_PLOT {
  pdfFrontFPPropertyPopups = true;
  pdfBackFPPropertyPopups = true;
  pdfMetadata = true;
  pdfSingle = false;
  pdfGenMode: JOB_PLOT_GEN_MODE = 'all-layers-one-file';
  /** `rgba(0,0,0,0)` upstream: "an unspecified colour". */
  pdfBackgroundColor = 'rgba(0,0,0,0)';

  constructor() {
    super('pdf', 'pdf', false);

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
      'pdf_metadata',
      () => this.pdfMetadata,
      (v) => {
        this.pdfMetadata = v;
      },
      true,
    );
    p(
      'single_document',
      () => this.pdfSingle,
      (v) => {
        this.pdfSingle = v;
      },
      false,
    );
    p(
      'front_fp_property_popups',
      () => this.pdfFrontFPPropertyPopups,
      (v) => {
        this.pdfFrontFPPropertyPopups = v;
      },
      true,
    );
    p(
      'back_fp_property_popups',
      () => this.pdfBackFPPropertyPopups,
      (v) => {
        this.pdfBackFPPropertyPopups = v;
      },
      true,
    );
    p(
      'pdf_gen_mode',
      () => this.pdfGenMode,
      (v) => {
        this.pdfGenMode = v;
      },
      'all-layers-one-file',
    );
    p(
      'background_color',
      () => this.pdfBackgroundColor,
      (v) => {
        this.pdfBackgroundColor = v;
      },
      'rgba(0,0,0,0)',
    );
  }

  override GetDefaultDescription(): string {
    return 'Export PDF';
  }
}
