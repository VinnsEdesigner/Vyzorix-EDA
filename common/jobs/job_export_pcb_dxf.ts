// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * JOB_EXPORT_PCB_DXF (`common/jobs/job_export_pcb_dxf.h/.cpp`): the board as DXF.
 */
import { JOB_EXPORT_PCB_PLOT, type JOB_PLOT_GEN_MODE } from './job_export_pcb_plot.js';
import { JobParam } from './job.js';

/** `JOB_EXPORT_PCB_DXF::DXF_UNITS`, serialised as `in` / `mm`. */
export type JOB_DXF_UNITS = 'in' | 'mm';

export class JOB_EXPORT_PCB_DXF extends JOB_EXPORT_PCB_PLOT {
  plotGraphicItemsUsingContours = true;
  polygonMode = true;
  dxfUnits: JOB_DXF_UNITS = 'in';
  genMode: JOB_PLOT_GEN_MODE = 'multi';

  constructor() {
    super('dxf', 'dxf', false);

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
      'plot_graphic_items_using_contours',
      () => this.plotGraphicItemsUsingContours,
      (v) => {
        this.plotGraphicItemsUsingContours = v;
      },
      true,
    );
    p(
      'units',
      () => this.dxfUnits,
      (v) => {
        this.dxfUnits = v;
      },
      'in',
    );
    p(
      'polygon_mode',
      () => this.polygonMode,
      (v) => {
        this.polygonMode = v;
      },
      true,
    );
    p(
      'gen_mode',
      () => this.genMode,
      (v) => {
        this.genMode = v;
      },
      'multi',
    );
  }

  override GetDefaultDescription(): string {
    return 'Export DXF';
  }
}
