// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * JOB_EXPORT_PCB_GENCAD (`common/jobs/job_export_pcb_gencad.h/.cpp`): the board
 * as a GenCAD file.
 */
import { JOB, JobParam } from './job.js';

export class JOB_EXPORT_PCB_GENCAD extends JOB {
  flipBottomPads = false;
  useIndividualShapes = false;
  storeOriginCoords = false;
  useDrillOrigin = false;
  useUniquePins = false;

  constructor() {
    super('gencad', false);

    const p = <T>(aPath: string, aGet: () => T, aSet: (v: T) => void, aDefault: T): void => {
      this.params.push(new JobParam<T>(aPath, aGet, aSet, aDefault) as JobParam<unknown>);
    };

    p(
      'flip_bottom_pads',
      () => this.flipBottomPads,
      (v) => {
        this.flipBottomPads = v;
      },
      false,
    );
    p(
      'use_individual_shapes',
      () => this.useIndividualShapes,
      (v) => {
        this.useIndividualShapes = v;
      },
      false,
    );
    p(
      'store_origin_coords',
      () => this.storeOriginCoords,
      (v) => {
        this.storeOriginCoords = v;
      },
      false,
    );
    p(
      'use_drill_origin',
      () => this.useDrillOrigin,
      (v) => {
        this.useDrillOrigin = v;
      },
      false,
    );
    p(
      'use_unique_pins',
      () => this.useUniquePins,
      (v) => {
        this.useUniquePins = v;
      },
      false,
    );
  }

  override GetDefaultDescription(): string {
    return 'Export GenCAD File';
  }
}
