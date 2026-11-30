// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * JOB_EXPORT_PCB_3D (`common/jobs/job_export_pcb_3d.h/.cpp`): the board as a 3D
 * model — STEP or VRML, with the switches the 3D viewer's export dialog offers.
 *
 * ### Why the defaults are written here
 *
 * Upstream's job holds an `EXPORTER_STEP_PARAMS`, whose defaults live in
 * `pcbnew/exporters/step/exporter_step.cpp`. This package sits *below* `pcbnew`,
 * so it cannot import that object — a common→pcbnew import is the cycle the
 * tree is arranged to avoid. The defaults are therefore written out below and
 * pinned to `defaultStepParams()` by a test in `qa/unittests/common/jobs/`, so
 * the two cannot drift apart without the gate failing.
 *
 * `format` starts as `UNKNOWN` upstream, which means "decide from the output
 * file's extension"; that is kept rather than defaulted to STEP, because a
 * caller naming `board.wrl` means VRML.
 */
import { JOB, JobParam } from './job.js';

/** `JOB_EXPORT_PCB_3D::FORMAT`, serialised by name; `unknown` defers to the extension. */
export type JOB_3D_FORMAT = 'unknown' | 'step' | 'stpz' | 'brep' | 'xao' | 'glb' | 'vrml';
/** `JOB_EXPORT_PCB_3D::VRML_UNITS`. */
export type JOB_3D_VRML_UNITS = 'in' | 'm' | 'mm' | 'tenths';

/** `EXPORTER_STEP_PARAMS`, as this package can hold it. */
export interface Job3dParams {
  netFilter: string;
  componentFilter: string;
  /** Board units. */
  origin: { x: number; y: number };
  useGridOrigin: boolean;
  useDrillOrigin: boolean;
  useDefinedOrigin: boolean;
  usePcbCenterOrigin: boolean;
  includeUnspecified: boolean;
  includeDNP: boolean;
  substModels: boolean;
  boardOnly: boolean;
  exportBoardBody: boolean;
  exportComponents: boolean;
  exportTracksVias: boolean;
  exportPads: boolean;
  exportZones: boolean;
  exportInnerCopper: boolean;
  exportSilkscreen: boolean;
  exportSoldermask: boolean;
  fuseShapes: boolean;
  fillAllVias: boolean;
  extraPadThickness: boolean;
  optimizeStep: boolean;
  cutViasInBody: boolean;
  boardOutlinesChainingEpsilon: number;
  overwrite: boolean;
  format: string;
}

/**
 * `defaultStepParams()` from `pcbnew/exporters/step/exporter_step.ts`.
 *
 * A copy, and pinned as one: `qa/unittests/common/jobs/job_export_pcb_3d.test.ts`
 * compares every field to the exporter's own function.
 */
export function defaultJob3dParams(): Job3dParams {
  return {
    netFilter: '',
    componentFilter: '',
    origin: { x: 0, y: 0 },
    useGridOrigin: false,
    useDrillOrigin: false,
    useDefinedOrigin: false,
    usePcbCenterOrigin: false,
    includeUnspecified: true,
    includeDNP: true,
    substModels: true,
    boardOnly: false,
    exportBoardBody: true,
    exportComponents: true,
    exportTracksVias: false,
    exportPads: false,
    exportZones: false,
    exportInnerCopper: false,
    exportSilkscreen: false,
    exportSoldermask: false,
    fuseShapes: false,
    fillAllVias: false,
    extraPadThickness: true,
    optimizeStep: true,
    cutViasInBody: false,
    boardOutlinesChainingEpsilon: 0.01,
    overwrite: false,
    format: 'step',
  };
}

export class JOB_EXPORT_PCB_3D extends JOB {
  hasUserOrigin = false;
  filename = '';
  format: JOB_3D_FORMAT = 'unknown';
  vrmlUnits: JOB_3D_VRML_UNITS = 'm';
  vrmlModelDir = '';
  vrmlRelativePaths = false;
  variant = '';

  /** `m_3dparams`. */
  readonly params3d: Job3dParams = defaultJob3dParams();

  constructor() {
    super('3d', false);

    const d = this.params3d;
    const p = <T>(aPath: string, aGet: () => T, aSet: (v: T) => void, aDefault: T): void => {
      this.params.push(new JobParam<T>(aPath, aGet, aSet, aDefault) as JobParam<unknown>);
    };

    p(
      'overwrite',
      () => d.overwrite,
      (v) => {
        d.overwrite = v;
      },
      d.overwrite,
    );
    p(
      'use_grid_origin',
      () => d.useGridOrigin,
      (v) => {
        d.useGridOrigin = v;
      },
      d.useGridOrigin,
    );
    p(
      'use_drill_origin',
      () => d.useDrillOrigin,
      (v) => {
        d.useDrillOrigin = v;
      },
      d.useDrillOrigin,
    );
    p(
      'use_defined_origin',
      () => d.useDefinedOrigin,
      (v) => {
        d.useDefinedOrigin = v;
      },
      d.useDefinedOrigin,
    );
    p(
      'use_pcb_center_origin',
      () => d.usePcbCenterOrigin,
      (v) => {
        d.usePcbCenterOrigin = v;
      },
      d.usePcbCenterOrigin,
    );
    p(
      'board_only',
      () => d.boardOnly,
      (v) => {
        d.boardOnly = v;
      },
      d.boardOnly,
    );
    p(
      'include_unspecified',
      () => d.includeUnspecified,
      (v) => {
        d.includeUnspecified = v;
      },
      d.includeUnspecified,
    );
    p(
      'include_dnp',
      () => d.includeDNP,
      (v) => {
        d.includeDNP = v;
      },
      d.includeDNP,
    );
    p(
      'subst_models',
      () => d.substModels,
      (v) => {
        d.substModels = v;
      },
      d.substModels,
    );
    p(
      'optimize_step',
      () => d.optimizeStep,
      (v) => {
        d.optimizeStep = v;
      },
      d.optimizeStep,
    );
    p(
      'has_user_origin',
      () => this.hasUserOrigin,
      (v) => {
        this.hasUserOrigin = v;
      },
      false,
    );
    // Millimetres in the file, board units in the exporter.
    p(
      'user_origin.x',
      () => d.origin.x / 1e6,
      (v) => {
        d.origin.x = Math.round(v * 1e6);
      },
      0,
    );
    p(
      'user_origin.y',
      () => d.origin.y / 1e6,
      (v) => {
        d.origin.y = Math.round(v * 1e6);
      },
      0,
    );
    p(
      'board_outlines_chaining_epsilon',
      () => d.boardOutlinesChainingEpsilon,
      (v) => {
        d.boardOutlinesChainingEpsilon = v;
      },
      d.boardOutlinesChainingEpsilon,
    );
    p(
      'cut_vias_in_body',
      () => d.cutViasInBody,
      (v) => {
        d.cutViasInBody = v;
      },
      d.cutViasInBody,
    );
    p(
      'export_board_body',
      () => d.exportBoardBody,
      (v) => {
        d.exportBoardBody = v;
      },
      d.exportBoardBody,
    );
    p(
      'export_components',
      () => d.exportComponents,
      (v) => {
        d.exportComponents = v;
      },
      d.exportComponents,
    );
    p(
      'export_tracks',
      () => d.exportTracksVias,
      (v) => {
        d.exportTracksVias = v;
      },
      d.exportTracksVias,
    );
    p(
      'export_pads',
      () => d.exportPads,
      (v) => {
        d.exportPads = v;
      },
      d.exportPads,
    );
    p(
      'export_zones',
      () => d.exportZones,
      (v) => {
        d.exportZones = v;
      },
      d.exportZones,
    );
    p(
      'export_inner_copper',
      () => d.exportInnerCopper,
      (v) => {
        d.exportInnerCopper = v;
      },
      d.exportInnerCopper,
    );
    p(
      'export_silkscreen',
      () => d.exportSilkscreen,
      (v) => {
        d.exportSilkscreen = v;
      },
      d.exportSilkscreen,
    );
    p(
      'export_soldermask',
      () => d.exportSoldermask,
      (v) => {
        d.exportSoldermask = v;
      },
      d.exportSoldermask,
    );
    p(
      'fuse_shapes',
      () => d.fuseShapes,
      (v) => {
        d.fuseShapes = v;
      },
      d.fuseShapes,
    );
    p(
      'fill_all_vias',
      () => d.fillAllVias,
      (v) => {
        d.fillAllVias = v;
      },
      d.fillAllVias,
    );
    p(
      'extra_pad_thickness',
      () => d.extraPadThickness,
      (v) => {
        d.extraPadThickness = v;
      },
      d.extraPadThickness,
    );
    p(
      'net_filter',
      () => d.netFilter,
      (v) => {
        d.netFilter = v;
      },
      d.netFilter,
    );
    p(
      'component_filter',
      () => d.componentFilter,
      (v) => {
        d.componentFilter = v;
      },
      d.componentFilter,
    );
    p(
      'vrml_model_dir',
      () => this.vrmlModelDir,
      (v) => {
        this.vrmlModelDir = v;
      },
      '',
    );
    p(
      'vrml_relative_paths',
      () => this.vrmlRelativePaths,
      (v) => {
        this.vrmlRelativePaths = v;
      },
      false,
    );
    p(
      'vrml_units',
      () => this.vrmlUnits,
      (v) => {
        this.vrmlUnits = v;
      },
      'm',
    );
    p(
      'format',
      () => this.format,
      (v) => {
        this.format = v;
      },
      'unknown',
    );
    p(
      'occt_format',
      () => d.format,
      (v) => {
        d.format = v;
      },
      d.format,
    );
    p(
      'variant',
      () => this.variant,
      (v) => {
        this.variant = v;
      },
      '',
    );
  }

  override GetDefaultDescription(): string {
    return 'Export 3D Model';
  }
}
