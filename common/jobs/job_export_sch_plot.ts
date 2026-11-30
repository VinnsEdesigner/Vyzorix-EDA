// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * JOB_EXPORT_SCH_PLOT (`common/jobs/job_export_sch_plot.h/.cpp`): the schematic
 * plot job and its five format subclasses.
 *
 * One base class, `JOB( "plot", … )`, and a subclass per format that only sets
 * the default `format`. That is why a jobset holds `sch_export_plot_pdf` but the
 * dispatcher runs one `"plot"` handler: the registry name picks the default, and
 * the file's own `format` key (a base parameter) may still override it — which
 * is upstream's behaviour, not an accident of this port.
 *
 * The `format` parameter's default is **`pdf`**, whatever subclass registered
 * it: `JOB_EXPORT_SCH_PLOT`'s constructor registers the parameter with
 * `m_plotFormat`'s value at that moment (`job_export_sch_plot.cpp:45-62`), and
 * only then does the subclass assign its own. A file that omits `format` thus
 * reads back as `pdf`, exactly as upstream's `JOB_PARAM::FromJson` does; KiCad
 * writes every parameter, so this only affects a hand-written jobset.
 *
 * `m_plotPages` and `m_defaultFont` are not parameters upstream and are not
 * here: they belong to the dialog, not the file.
 */
import { JOB, JobParam, JobParamList } from './job.js';

/** `JOB_PAGE_SIZE`, serialised as `auto` / `A4` / `A`. */
export type JOB_PAGE_SIZE = 'auto' | 'A4' | 'A';

/** `SCH_PLOT_FORMAT`, serialised by name. */
export type SCH_PLOT_FORMAT = 'hpgl' | 'post' | 'dxf' | 'pdf' | 'svg';

export abstract class JOB_EXPORT_SCH_PLOT extends JOB {
  plotFormat: SCH_PLOT_FORMAT;

  drawingSheet = '';
  plotAll = true;
  plotDrawingSheet = true;
  showHopOver = false;
  blackAndWhite = false;
  pageSizeSelect: JOB_PAGE_SIZE = 'auto';
  useBackgroundColor = true;
  minPenWidth = 847; // hairline @ 300dpi (job_export_sch_plot.cpp:56)
  pdfPropertyPopups = true;
  pdfHierarchicalLinks = true;
  pdfMetadata = true;
  theme = '';
  variant = '';

  /** Variant names to export. Empty means the default variant only. */
  variantNames: string[] = [];

  constructor(aOutputIsDirectory: boolean) {
    super('plot', aOutputIsDirectory);
    this.plotFormat = 'pdf';

    const p = <T>(aPath: string, aGet: () => T, aSet: (v: T) => void, aDefault: T): void => {
      this.params.push(new JobParam<T>(aPath, aGet, aSet, aDefault) as JobParam<unknown>);
    };

    p(
      'format',
      () => this.plotFormat,
      (v) => {
        this.plotFormat = v;
      },
      'pdf' as SCH_PLOT_FORMAT,
    );
    p(
      'drawing_sheet',
      () => this.drawingSheet,
      (v) => {
        this.drawingSheet = v;
      },
      '',
    );
    p(
      'plot_all',
      () => this.plotAll,
      (v) => {
        this.plotAll = v;
      },
      true,
    );
    p(
      'plot_drawing_sheet',
      () => this.plotDrawingSheet,
      (v) => {
        this.plotDrawingSheet = v;
      },
      true,
    );
    p(
      'black_and_white',
      () => this.blackAndWhite,
      (v) => {
        this.blackAndWhite = v;
      },
      false,
    );
    p(
      'show_hop_over',
      () => this.showHopOver,
      (v) => {
        this.showHopOver = v;
      },
      false,
    );
    p(
      'page_size',
      () => this.pageSizeSelect,
      (v) => {
        this.pageSizeSelect = v;
      },
      'auto' as JOB_PAGE_SIZE,
    );
    p(
      'use_background_color',
      () => this.useBackgroundColor,
      (v) => {
        this.useBackgroundColor = v;
      },
      true,
    );
    p(
      'min_pen_width',
      () => this.minPenWidth,
      (v) => {
        this.minPenWidth = v;
      },
      847,
    );
    p(
      'pdf_property_popups',
      () => this.pdfPropertyPopups,
      (v) => {
        this.pdfPropertyPopups = v;
      },
      true,
    );
    p(
      'pdf_hierarchical_links',
      () => this.pdfHierarchicalLinks,
      (v) => {
        this.pdfHierarchicalLinks = v;
      },
      true,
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
      'color_theme',
      () => this.theme,
      (v) => {
        this.theme = v;
      },
      '',
    );
    p(
      'variant_name',
      () => this.variant,
      (v) => {
        this.variant = v;
      },
      '',
    );
    this.params.push(
      new JobParamList<string>(
        'variant_names',
        () => this.variantNames,
        (v) => {
          this.variantNames = v;
        },
        [],
      ) as JobParamList<unknown>,
    );
  }
}

/** `JOB_EXPORT_SCH_PLOT_PDF`: one document, a page per sheet. */
export class JOB_EXPORT_SCH_PLOT_PDF extends JOB_EXPORT_SCH_PLOT {
  constructor(aOutputIsDirectory = false) {
    super(aOutputIsDirectory);
    this.plotFormat = 'pdf';
  }

  override GetDefaultDescription(): string {
    return 'Export PDF';
  }
}

/** `JOB_EXPORT_SCH_PLOT_DXF`: a directory of DXF files. */
export class JOB_EXPORT_SCH_PLOT_DXF extends JOB_EXPORT_SCH_PLOT {
  constructor() {
    super(true);
    this.plotFormat = 'dxf';
  }

  override GetDefaultDescription(): string {
    return 'Export DXF';
  }
}

/** `JOB_EXPORT_SCH_PLOT_SVG`: a directory of SVG files. */
export class JOB_EXPORT_SCH_PLOT_SVG extends JOB_EXPORT_SCH_PLOT {
  constructor() {
    super(true);
    this.plotFormat = 'svg';
  }

  override GetDefaultDescription(): string {
    return 'Export SVG';
  }
}

/** `JOB_EXPORT_SCH_PLOT_PS`: a directory of PostScript files. */
export class JOB_EXPORT_SCH_PLOT_PS extends JOB_EXPORT_SCH_PLOT {
  constructor() {
    super(true);
    this.plotFormat = 'post';
  }

  override GetDefaultDescription(): string {
    return 'Export Postscript';
  }
}

/** `JOB_EXPORT_SCH_PLOT_HPGL`: deprecated; KiCad 10 refuses to plot it. */
export class JOB_EXPORT_SCH_PLOT_HPGL extends JOB_EXPORT_SCH_PLOT {
  constructor() {
    super(true);
    this.plotFormat = 'hpgl';
  }

  override GetDefaultDescription(): string {
    return 'Export HPGL';
  }
}
