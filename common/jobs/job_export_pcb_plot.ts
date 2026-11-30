// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * JOB_EXPORT_PCB_PLOT (`common/jobs/job_export_pcb_plot.h/.cpp`): the settings
 * every plot job shares — Gerbers, drill, PDF, SVG, DXF, PostScript, HPGL.
 *
 * Twenty parameters, and the two interesting ones are the layer lists: upstream
 * stores them as an `LSEQ`, which serialises as an **array of layer names** (or
 * ids), not as a hex mask. That is the piece I expected to be a `PCB_PLOT_PARAMS`
 * blob and was not — worth the check, because inventing a shape here would have
 * made every plot job in a real jobset unreadable.
 *
 * Dotted keys are flat keys: `JOB_PARAM::ToJson` writes `j[m_jsonPath]`, so the
 * drill job's `excellon.mirror_y` is a key with a dot in it, not a nested
 * object. Kept, because a reader that nested it would fail on KiCad's file.
 */
import { JOB, JobParam } from './job.js';

/** `JOB_EXPORT_PCB_PLOT::PLOT_FORMAT`, serialised by name. */
export type JOB_PLOT_FORMAT = 'hpgl' | 'gerber' | 'post' | 'dxf' | 'pdf' | 'svg';

/**
 * The plot jobs' `GEN_MODE`, as each one spells it.
 *
 * They are *not* one enum upstream: the PDF job has three values named
 * `all-layers-one-file`, `all-layers-separate-files` and
 * `one-page-per-layer-one-file`, while PostScript and DXF have `multi` /
 * `single`, and the SVG job has `multi` / `single` again. One union covers all
 * three spellings; a job validates its own subset where it matters.
 */
export type JOB_PLOT_GEN_MODE =
  | 'all-layers-one-file'
  | 'all-layers-separate-files'
  | 'one-page-per-layer-one-file'
  | 'multi'
  | 'single';

/** `DRILL_MARKS`, serialised as `none` / `small` / `full`. */
export type JOB_DRILL_MARKS = 'none' | 'small' | 'full';

export abstract class JOB_EXPORT_PCB_PLOT extends JOB {
  readonly plotFormat: JOB_PLOT_FORMAT;

  filename = '';
  colorTheme = '';
  drawingSheet = '';
  variant = '';

  // Common options, in the constructor's order (`job_export_pcb_plot.cpp`).
  mirror = false;
  blackAndWhite = false;
  negative = false;
  scale = 1.0;
  sketchPadsOnFabLayers = false;
  hideDNPFPsOnFabLayers = false;
  sketchDNPFPsOnFabLayers = true;
  crossoutDNPFPsOnFabLayers = true;
  plotFootprintValues = true;
  plotRefDes = true;
  plotDrawingSheet = true;
  subtractSolderMaskFromSilk = false;
  plotPadNumbers = false;

  /** `LSEQ`: layer names, in plot order. */
  plotLayerSequence: string[] = [];
  /** Layers drawn on every individual layer plot. */
  plotOnAllLayersSequence: string[] = [];

  drillShapeOption: JOB_DRILL_MARKS = 'full';
  useDrillOrigin = false;
  checkZonesBeforePlot = false;

  constructor(aFormat: JOB_PLOT_FORMAT, aType: string, aOutputIsDirectory: boolean) {
    super(aType, aOutputIsDirectory);
    this.plotFormat = aFormat;
    this.registerParams();
  }

  /** The parameter list, in upstream's order. */
  private registerParams(): void {
    const p = <T>(aPath: string, aGet: () => T, aSet: (v: T) => void, aDefault: T): void => {
      this.params.push(new JobParam<T>(aPath, aGet, aSet, aDefault) as JobParam<unknown>);
    };

    // `JOB_PARAM_LSEQ`: an array of layer names, unknown names dropped.
    this.params.push(
      new JobParam<string[]>(
        'layers',
        () => this.plotLayerSequence,
        (v) => {
          this.plotLayerSequence = Array.isArray(v) ? v.filter((n) => typeof n === 'string') : [];
        },
        [],
      ) as JobParam<unknown>,
    );
    this.params.push(
      new JobParam<string[]>(
        'layers_to_include_on_all_layers',
        () => this.plotOnAllLayersSequence,
        (v) => {
          this.plotOnAllLayersSequence = Array.isArray(v)
            ? v.filter((n) => typeof n === 'string')
            : [];
        },
        [],
      ) as JobParam<unknown>,
    );

    p(
      'mirror',
      () => this.mirror,
      (v) => {
        this.mirror = v;
      },
      false,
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
      'negative',
      () => this.negative,
      (v) => {
        this.negative = v;
      },
      false,
    );
    p(
      'plot_footprint_values',
      () => this.plotFootprintValues,
      (v) => {
        this.plotFootprintValues = v;
      },
      true,
    );
    p(
      'plot_ref_des',
      () => this.plotRefDes,
      (v) => {
        this.plotRefDes = v;
      },
      true,
    );
    p(
      'hide_dnp_footprints_on_fab_layers',
      () => this.hideDNPFPsOnFabLayers,
      (v) => {
        this.hideDNPFPsOnFabLayers = v;
      },
      false,
    );
    p(
      'sketch_dnp_footprints_on_fab_layers',
      () => this.sketchDNPFPsOnFabLayers,
      (v) => {
        this.sketchDNPFPsOnFabLayers = v;
      },
      true,
    );
    p(
      'crossout_dnp_footprints_on_fab_layers',
      () => this.crossoutDNPFPsOnFabLayers,
      (v) => {
        this.crossoutDNPFPsOnFabLayers = v;
      },
      true,
    );
    p(
      'sketch_pads_on_fab_layers',
      () => this.sketchPadsOnFabLayers,
      (v) => {
        this.sketchPadsOnFabLayers = v;
      },
      false,
    );
    p(
      'plot_pad_numbers',
      () => this.plotPadNumbers,
      (v) => {
        this.plotPadNumbers = v;
      },
      false,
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
      'subtract_solder_mask_from_silk',
      () => this.subtractSolderMaskFromSilk,
      (v) => {
        this.subtractSolderMaskFromSilk = v;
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
      'drill_shape',
      () => this.drillShapeOption,
      (v) => {
        this.drillShapeOption = v;
      },
      'full',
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
      'check_zones',
      () => this.checkZonesBeforePlot,
      (v) => {
        this.checkZonesBeforePlot = v;
      },
      false,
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
}
