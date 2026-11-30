// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * JOB_FP_EXPORT_SVG (`common/jobs/job_fp_export_svg.h/.cpp`): the footprint
 * editor's SVG export, a board plot job with the SVG format and a directory
 * output.
 *
 * `m_libraryPath` and `m_footprint` are **not** parameters upstream: the CLI
 * fills them from its arguments, and they are not written to a file. Here
 * `m_footprint` *is* a parameter, so `RunJob` can select one footprint; the
 * type is `cliOnly`, so no `.kicad_jobset` ever carries it.
 */
import { JOB_EXPORT_PCB_PLOT } from './job_export_pcb_plot.js';
import { JobParam } from './job.js';

export class JOB_FP_EXPORT_SVG extends JOB_EXPORT_PCB_PLOT {
  /** The footprint library the CLI was pointed at (not serialised). */
  libraryPath = '';
  /** One footprint to export; empty means the whole library (not serialised). */
  footprint = '';

  constructor() {
    super('svg', 'fpsvg', true);

    // `job_fp_export_svg.cpp:30-36`.
    this.blackAndWhite = false;
    this.sketchPadsOnFabLayers = false;
    this.hideDNPFPsOnFabLayers = false;
    this.sketchDNPFPsOnFabLayers = true;
    this.crossoutDNPFPsOnFabLayers = true;

    // Upstream sets `m_footprint` from `--fp` and does not serialise it. It is a
    // parameter here so `RunJob` can select one footprint; the type is
    // `cliOnly`, so no `.kicad_jobset` ever carries it.
    this.params.push(
      new JobParam<string>(
        'footprint',
        () => this.footprint,
        (v) => {
          this.footprint = v;
        },
        '',
      ) as JobParam<unknown>,
    );
  }

  /** Upstream inherits `JOB::GetDefaultDescription`, which is empty. */
  override GetDefaultDescription(): string {
    return '';
  }
}
