// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * JOB_EXPORT_PCB_GERBER (`common/jobs/job_export_pcb_gerber.h/.cpp`): one
 * Gerber, and the base the `gerbers` job extends.
 *
 * One inherited default changes: `plot_drawing_sheet` is false for a Gerber,
 * because a drawing sheet in a fabrication layer is not something a fabricator
 * wants. The parameter was registered with `true` before the subclass turned it
 * off, so a file that omits the key still gets `true` — upstream's own
 * behaviour, kept rather than tidied.
 */
import { JOB_EXPORT_PCB_PLOT } from './job_export_pcb_plot.js';
import { JobParam } from './job.js';

export class JOB_EXPORT_PCB_GERBER extends JOB_EXPORT_PCB_PLOT {
  includeNetlistAttributes = true;
  useX2Format = true;
  disableApertureMacros = false;
  useProtelFileExtension = true;
  precision = 5;

  constructor(aType = 'gerber') {
    super('gerber', aType, false);

    // `m_plotDrawingSheet = false` in the constructor body: the member changes,
    // the registered default does not.
    this.plotDrawingSheet = false;

    const p = <T>(aPath: string, aGet: () => T, aSet: (v: T) => void, aDefault: T): void => {
      this.params.push(new JobParam<T>(aPath, aGet, aSet, aDefault) as JobParam<unknown>);
    };

    p(
      'include_netlist_attributes',
      () => this.includeNetlistAttributes,
      (v) => {
        this.includeNetlistAttributes = v;
      },
      true,
    );
    p(
      'use_x2_format',
      () => this.useX2Format,
      (v) => {
        this.useX2Format = v;
      },
      true,
    );
    p(
      'disable_aperture_macros',
      () => this.disableApertureMacros,
      (v) => {
        this.disableApertureMacros = v;
      },
      false,
    );
    p(
      'use_protel_file_extension',
      () => this.useProtelFileExtension,
      (v) => {
        this.useProtelFileExtension = v;
      },
      true,
    );
    p(
      'precision',
      () => this.precision,
      (v) => {
        this.precision = v;
      },
      5,
    );
  }

  override GetDefaultDescription(): string {
    return 'Export single Gerber';
  }
}
