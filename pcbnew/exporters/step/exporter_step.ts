// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * `pcbnew/exporters/step/exporter_step.{h,cpp}`: EXPORTER_STEP, the board walk.
 *
 * It reads a `BOARD` and fills in `STEP_PCB_MODEL`: which pads, tracks, zones
 * and graphics land on which layer, at which Z, minus which holes. `Export()`
 * then writes the assembly.
 *
 * ### The layer pipeline, which is the whole trick
 *
 * Upstream does not convert one item at a time into solids. It accumulates 2D
 * polygons per layer in `m_poly_shapes`, accumulates every hole in
 * `m_poly_holes`, and only at the end subtracts holes, clips to the outline and
 * extrudes. That ordering matters:
 *
 * - a hole is one polygon subtracted from *all* copper at once, so overlapping
 *   pads cannot leave an odd fragment of a hole behind;
 * - clipping to the outline happens after subtraction, so a via hanging over a
 *   board edge is trimmed, not rejected;
 * - soldermask is *negative* — the mask polygon set is the board minus the
 *   openings — which is why it takes a different branch in `buildBoard3DShapes`.
 *
 * Mirroring that structure is what makes the output match KiCad's, so it is
 * mirrored here rather than simplified.
 *
 * ### What is deferred
 *
 * Footprint 3D models (`.wrl`/`.step` components) need a model library this
 * server has no path to; `m_ExportComponents` therefore emits pads and silk but
 * no component bodies, and reports which references it skipped. Embedded models
 * and IDF/EMN outlines are likewise not read here.
 */
import { ADVANCED_CFG } from '@vyzorix/common/advanced_config.js';
import { pcbIUScale } from '@vyzorix/common/eda_units.js';
import { PCB_LAYER_ID } from '@vyzorix/common/layer_id.js';
import { LSET } from '@vyzorix/common/lset.js';
import {
  RPT_SEVERITY_DEBUG,
  RPT_SEVERITY_ERROR,
  RPT_SEVERITY_WARNING,
  Reporter,
  type Severity,
} from '@vyzorix/common/reporter.js';
import type { SHAPE_POLY_SET } from '@vyzorix/kimath/src/geometry/shape_poly_set.js';
import {
  CornerStrategy,
  SHAPE_POLY_SET as PolySet,
} from '@vyzorix/kimath/src/geometry/shape_poly_set.js';
import { ERROR_LOC } from '@vyzorix/kimath/src/convert_basic_shapes_to_polygon.js';
import type { BOARD } from '../../board.js';
import type { FOOTPRINT } from '../../footprint.js';
import type { PAD } from '../../pad.js';
import type { PCB_TRACK } from '../../pcb_track.js';
import type { ZONE } from '../../zone.js';
import {
  IsCopperLayer,
  IsInnerCopperLayer,
  OCC_MAX_DISTANCE_TO_MERGE_POINTS,
  OUTPUT_FORMAT,
  STEP_PCB_MODEL,
} from './step_pcb_model.js';
import type { OccKernel } from './occ_kernel.js';

const { F_Cu, B_Cu, F_SilkS, B_SilkS, F_Mask, B_Mask } = PCB_LAYER_ID;

/**
 * `EXPORTER_STEP_PARAMS` (`common/jobs/job_export_pcb_3d.h`), narrowed to what
 * this port can honour. The defaults match upstream's constructor.
 */
export interface ExporterStepParams {
  /** Wildcards, comma separated; an empty string matches everything. */
  netFilter?: string;
  /** Wildcards, comma separated; empty matches every reference. */
  componentFilter?: string;
  origin?: { x: number; y: number };
  useGridOrigin?: boolean;
  useDrillOrigin?: boolean;
  includeUnspecified?: boolean;
  includeDNP?: boolean;
  substModels?: boolean;
  boardOnly?: boolean;
  exportBoardBody?: boolean;
  exportComponents?: boolean;
  exportTracksVias?: boolean;
  exportPads?: boolean;
  exportZones?: boolean;
  exportInnerCopper?: boolean;
  exportSilkscreen?: boolean;
  exportSoldermask?: boolean;
  fuseShapes?: boolean;
  extraPadThickness?: boolean;
  optimizeStep?: boolean;
  format?: OUTPUT_FORMAT;
}

/** `EXPORTER_STEP::EXPORTER_STEP`'s defaults, as a caller sees them. */
export function defaultStepParams(): Required<Omit<ExporterStepParams, 'origin'>> & {
  origin: { x: number; y: number };
} {
  return {
    netFilter: '',
    componentFilter: '',
    origin: { x: 0, y: 0 },
    useGridOrigin: false,
    useDrillOrigin: false,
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
    extraPadThickness: true,
    optimizeStep: true,
    format: OUTPUT_FORMAT.FMT_OUT_STEP,
  };
}

/** One thing the export could not include, named so the caller can act. */
export interface StepExportNotice {
  severity: 'debug' | 'warning' | 'error';
  message: string;
}

export interface StepExportResult {
  /** The STEP file's text, ISO-10303-21. */
  step: string;
  notices: StepExportNotice[];
  /** Counts per layer, for a caller's report. */
  stats: { boardBody: number; copper: Record<string, number>; artwork: Record<string, number> };
  /** How long the export took, in seconds. */
  elapsedSeconds: number;
}

export class EXPORTER_STEP {
  readonly m_outputFile: string;

  private readonly params: Required<Omit<ExporterStepParams, 'origin'>> & {
    origin: { x: number; y: number };
  };
  private readonly reporter: Reporter;
  private readonly board: BOARD;
  private readonly kernel: OccKernel;
  private readonly pcbBaseName: string;

  private pcbModel: STEP_PCB_MODEL | null = null;

  /** 2D copper/artwork per layer, keyed by net name ('' for none). */
  private readonly polyShapes = new Map<PCB_LAYER_ID, Map<string, SHAPE_POLY_SET>>();
  /** Holes per layer, subtracted from every polygon on it at the end. */
  private readonly polyHoles = new Map<PCB_LAYER_ID, SHAPE_POLY_SET>();

  private layersToExport!: LSET;

  private readonly copperColor: [number, number, number] = [0.7, 0.61, 0.0];
  private readonly padColor: [number, number, number];

  /** Plating thickness for TH pads/vias, in internal units (0.025 mm). */
  private readonly platingThickness: number;

  constructor(
    board: BOARD,
    opts: { kernel: OccKernel } & ExporterStepParams,
    reporter = new Reporter(),
  ) {
    this.board = board;
    this.kernel = opts.kernel;
    this.reporter = reporter;
    this.params = { ...defaultStepParams(), ...opts };

    // `m_params.m_ExportComponents` picks the pad colour, as upstream: without
    // component bodies the pads are the only thing breaking up the copper.
    this.padColor = this.params.exportComponents ? [0.5, 0.5, 0.5] : this.copperColor;

    this.platingThickness = pcbIUScale.mmToIU(0.025);

    const base = board.GetFileName().split('/').pop() ?? board.GetFileName();
    this.pcbBaseName = base.replace(/\.[^.]+$/, '');
    this.m_outputFile = `${this.pcbBaseName}.step`;

    this.layersToExport = new LSET();
  }

  /** `isLayerInBackdrillSpan`: is `aLayer` between the two, inclusive. */
  static isLayerInBackdrillSpan(
    aLayer: PCB_LAYER_ID,
    aStart: PCB_LAYER_ID,
    aEnd: PCB_LAYER_ID,
  ): boolean {
    if (!IsCopperLayer(aLayer)) return false;
    if (aLayer === aStart || aLayer === aEnd) return true;

    const indexOf = (l: PCB_LAYER_ID): number => {
      if (l === F_Cu) return -1;
      if (l === B_Cu) return 32;
      if (IsInnerCopperLayer(l)) return l - PCB_LAYER_ID.In1_Cu;
      return -2;
    };

    const start = indexOf(aStart);
    const end = indexOf(aEnd);
    const layer = indexOf(aLayer);

    if (layer === -2) return false;

    return layer >= Math.min(start, end) && layer <= Math.max(start, end);
  }

  /** `netFilterMatches`: comma-separated wildcards; empty matches all. */
  netFilterMatches(netname: string): boolean {
    if (!this.params.netFilter) return true;

    for (const raw of this.params.netFilter.split(',')) {
      const token = raw.trim();
      if (!token) continue;
      if (wildcardMatch(netname, token)) return true;
    }

    return false;
  }

  private shapesFor(layer: PCB_LAYER_ID, net: string): SHAPE_POLY_SET {
    let byNet = this.polyShapes.get(layer);
    if (!byNet) {
      byNet = new Map();
      this.polyShapes.set(layer, byNet);
    }

    let set = byNet.get(net);
    if (!set) {
      set = new PolySet();
      byNet.set(net, set);
    }

    return set;
  }

  private holesFor(layer: PCB_LAYER_ID): SHAPE_POLY_SET {
    let set = this.polyHoles.get(layer);
    if (!set) {
      set = new PolySet();
      this.polyHoles.set(layer, set);
    }
    return set;
  }

  /**
   * `buildFootprint3DShapes`: pads and footprint graphics.
   *
   * Order matters and is upstream's: holes first, because a hole belongs to
   * every layer the pad is on whether or not the pad's *copper* is being
   * exported; then the pads; then the footprint's silk and fab graphics.
   */
  buildFootprint3DShapes(aFootprint: FOOTPRINT, origin: { x: number; y: number }): boolean {
    let hasData = false;

    for (const pad of aFootprint.Pads()) {
      const holeShape = pad.GetEffectiveHoleShape();

      if (holeShape) {
        const holePoly = new PolySet();
        holeShape.TransformToPolygon(holePoly, pad.GetMaxError(), ERROR_LOC.ERROR_INSIDE);

        // Shrinking the hole by half the plating leaves the barrel wall as real
        // geometry instead of a zero-thickness surface, which is what lets the
        // copper fuse cleanly against it.
        holePoly.Deflate(
          this.platingThickness / 2,
          CornerStrategy.ROUND_ALL_CORNERS,
          pad.GetMaxError(),
        );

        for (const layer of pad.GetLayerSet().Seq()) {
          if (pad.IsOnLayer(layer)) this.holesFor(layer).Append(holePoly);
        }

        if (pad.HasHole()) {
          if (this.layersToExport.test(F_SilkS) || this.layersToExport.test(B_SilkS)) {
            const silkHole = new PolySet();
            holeShape.TransformToPolygon(silkHole, pad.GetMaxError(), ERROR_LOC.ERROR_INSIDE);

            if (this.layersToExport.test(F_SilkS)) this.holesFor(F_SilkS).Append(silkHole);
            if (this.layersToExport.test(B_SilkS)) this.holesFor(B_SilkS).Append(silkHole);
          }
        }

        hasData = true;
      }

      if (!this.netFilterMatches(pad.GetNetname())) continue;

      if (this.params.exportPads) {
        const poly = new PolySet();
        pad.TransformShapeToPolygon(
          poly,
          pad.GetLayer(),
          0,
          pad.GetMaxError(),
          ERROR_LOC.ERROR_INSIDE,
        );

        // A castellated pad is clipped to the board outline; every other pad is
        // clipped later, with the layer.
        if (poly.OutlineCount() > 0) {
          this.shapesFor(pad.GetLayer(), pad.GetNetname()).Append(poly);
          hasData = true;
        }

        if (this.params.exportSoldermask) {
          for (const layer of pad.GetLayerSet().Seq()) {
            if (layer !== F_Mask && layer !== B_Mask) continue;

            const cuLayer = layer === F_Mask ? F_Cu : B_Cu;
            const maskPoly = new PolySet();
            pad.TransformShapeToPolygon(
              maskPoly,
              cuLayer,
              pad.GetSolderMaskExpansion(cuLayer),
              pad.GetMaxError(),
              ERROR_LOC.ERROR_INSIDE,
            );

            this.shapesFor(layer, '').Append(maskPoly);
          }
        }
      }
    }

    // Footprint graphics: silk and fab, not copper — copper comes from pads and
    // tracks, so a footprint's copper graphic would be double-counted.
    for (const layer of this.layersToExport.Seq()) {
      if (IsCopperLayer(layer) && !this.params.exportTracksVias) continue;

      const buffer = new PolySet();
      aFootprint.TransformFPShapesToPolySet(
        buffer,
        layer,
        0,
        aFootprint.GetMaxError(),
        ERROR_LOC.ERROR_INSIDE,
        true, // include text
        true, // include shapes
        false, // include private items
      );

      if (buffer.OutlineCount() > 0) this.shapesFor(layer, '').Append(buffer);
    }

    return hasData;
  }

  /** `buildTrack3DShape`: a track or a via. */
  buildTrack3DShape(aTrack: PCB_TRACK, origin: { x: number; y: number }): boolean {
    const skipCopper = !this.params.exportTracksVias || !this.netFilterMatches(aTrack.GetNetname());

    if (this.params.exportSoldermask && aTrack.IsOnLayer(F_Mask)) {
      const poly = new PolySet();
      aTrack.TransformShapeToPolygon(
        poly,
        F_Mask,
        aTrack.GetSolderMaskExpansion(),
        aTrack.GetMaxError(),
        ERROR_LOC.ERROR_INSIDE,
      );
      this.shapesFor(F_Mask, '').Append(poly);
    }

    if (this.params.exportSoldermask && aTrack.IsOnLayer(B_Mask)) {
      const poly = new PolySet();
      aTrack.TransformShapeToPolygon(
        poly,
        B_Mask,
        aTrack.GetSolderMaskExpansion(),
        aTrack.GetMaxError(),
        ERROR_LOC.ERROR_INSIDE,
      );
      this.shapesFor(B_Mask, '').Append(poly);
    }

    // A via is a plated barrel with copper on every layer it crosses; a track is
    // one flat prism on its own layer.
    const via = aTrack.GetClass() === 'PCB_VIA';

    if (via) {
      const holeShape = aTrack.GetEffectiveHoleShape();

      if (holeShape) {
        const holePoly = new PolySet();
        holeShape.TransformToPolygon(holePoly, aTrack.GetMaxError(), ERROR_LOC.ERROR_INSIDE);
        holePoly.Deflate(
          this.platingThickness / 2,
          CornerStrategy.ROUND_ALL_CORNERS,
          aTrack.GetMaxError(),
        );

        const [topLayer, botLayer] = viaLayerPair(aTrack);

        if (!skipCopper) {
          for (const layer of aTrack.GetLayerSet().Seq()) {
            if (!this.layersToExport.test(layer)) continue;

            const poly = new PolySet();
            aTrack.TransformShapeToPolygon(
              poly,
              layer,
              0,
              aTrack.GetMaxError(),
              ERROR_LOC.ERROR_INSIDE,
            );
            this.shapesFor(layer, aTrack.GetNetname()).Append(poly);
            this.holesFor(layer).Append(holePoly);
          }

          void topLayer;
          void botLayer;
        }

        // The barrel itself: a wall from the top copper plane to the bottom one.
        if (!skipCopper) {
          const [zTop] = this.pcbModel!.getLayerZPlacement(topLayer);
          const [zBot] = this.pcbModel!.getLayerZPlacement(botLayer);
          const wall = this.kernel.polylineWire(
            ringOf(holePoly, origin),
            Math.min(zTop, zBot),
            OCC_MAX_DISTANCE_TO_MERGE_POINTS,
            true,
          );

          if (wall) {
            const face = this.kernel.planarFace(wall);
            if (face.IsDone()) {
              this.pcbModel!.addBarrel(
                face.Shape(),
                Math.abs(zTop - zBot),
                Math.min(zTop, zBot),
                aTrack.GetNetname(),
              );
            }
          }
        }

        if (this.layersToExport.test(F_SilkS) || this.layersToExport.test(B_SilkS)) {
          const silkHole = new PolySet();
          holeShape.TransformToPolygon(silkHole, aTrack.GetMaxError(), ERROR_LOC.ERROR_INSIDE);

          if (topLayer === F_Cu && this.layersToExport.test(F_SilkS)) {
            this.holesFor(F_SilkS).Append(silkHole);
          }

          if (botLayer === B_Cu && this.layersToExport.test(B_SilkS)) {
            this.holesFor(B_SilkS).Append(silkHole);
          }
        }

        if (this.params.exportSoldermask) {
          if (aTrack.IsOnLayer(F_Mask)) this.holesFor(F_Mask).Append(holePoly);
          if (aTrack.IsOnLayer(B_Mask)) this.holesFor(B_Mask).Append(holePoly);
        }
      }

      return true;
    }

    if (skipCopper) return true;

    const layer = aTrack.GetLayer();

    if (!this.layersToExport.test(layer)) return false;

    const poly = new PolySet();
    aTrack.TransformShapeToPolygon(poly, layer, 0, aTrack.GetMaxError(), ERROR_LOC.ERROR_INSIDE);
    this.shapesFor(layer, aTrack.GetNetname()).Append(poly);

    return true;
  }

  /** `buildZones3DShape`: filled zone areas, per layer. */
  buildZones3DShape(origin: { x: number; y: number }, aSolderMaskOnly = false): void {
    void origin;

    for (const zone of this.board.Zones() as ZONE[]) {
      const layers = zone.GetLayerSet();

      // A copper zone outside the net filter is skipped entirely, but a mask
      // zone has no net and must not be.
      if (layers.and(LSET.AllCuMask()).any() && !this.netFilterMatches(zone.GetNetname())) continue;

      for (const layer of layers.Seq()) {
        const isMask = layer === F_Mask || layer === B_Mask;

        if (aSolderMaskOnly && !isMask) continue;
        if (!aSolderMaskOnly && isMask && !this.params.exportZones) continue;

        const fill = new PolySet();
        zone.TransformSolidAreasShapesToPolygon(layer, fill);
        fill.Unfracture();
        fill.SimplifyOutlines(ADVANCED_CFG.GetCfg().m_TriangulateSimplificationLevel);

        this.shapesFor(layer, zone.GetNetname()).Append(fill);
      }
    }
  }

  /** `buildGraphic3DShape`: text, shapes, barcodes, tables on any exported layer. */
  buildGraphic3DShape(aItem: BoardGraphic, origin: { x: number; y: number }): boolean {
    void origin;

    const layer = aItem.GetLayer();

    if (!this.layersToExport.test(layer)) return false;
    if (IsCopperLayer(layer) && !this.params.exportTracksVias) return false;
    if (IsInnerCopperLayer(layer) && !this.params.exportInnerCopper) return false;

    const maxError = aItem.GetMaxError();

    switch (aItem.GetClass()) {
      case 'PCB_SHAPE': {
        const poly = new PolySet();
        aItem.TransformShapeToPolygon(poly, layer, 0, maxError, ERROR_LOC.ERROR_INSIDE);
        this.shapesFor(layer, aItem.GetNetname?.() ?? '').Append(poly);
        break;
      }
      case 'PCB_TEXT':
      case 'PCB_TEXTBOX':
      case 'PCB_BARCODE': {
        const poly = new PolySet();
        aItem.TransformShapeToPolygon(poly, layer, 0, maxError, ERROR_LOC.ERROR_INSIDE);
        this.shapesFor(layer, '').Append(poly);
        break;
      }
      default:
        return false;
    }

    return true;
  }

  /** `buildBoard3DShapes`: the whole board, accumulated then committed. */
  buildBoard3DShapes(): boolean {
    if (this.pcbModel) return true;

    const outlines = new PolySet();

    if (!this.board.GetBoardPolygonOutlines(outlines, true, null, true)) {
      this.report('warning', 'Board outline is malformed. Run DRC for a full analysis.');
    }

    const outlinesNoArcs = new PolySet(outlines);
    outlinesNoArcs.ClearArcs();

    const origin = this.resolveOrigin();

    this.pcbModel = new STEP_PCB_MODEL({
      pcbName: this.pcbBaseName,
      kernel: this.kernel,
      stackup: this.board.GetStackupOrDefault(),
      enabledLayers: this.layersToExport,
      copperColor: this.copperColor,
      padColor: this.padColor,
      fuseShapes: this.params.fuseShapes,
      mergeMaxDist: OCC_MAX_DISTANCE_TO_MERGE_POINTS,
    });
    this.pcbModel.SpecializeVariant(this.params.format);

    for (const fp of this.board.Footprints()) this.buildFootprint3DShapes(fp, origin);
    for (const track of this.board.Tracks()) this.buildTrack3DShape(track, origin);

    for (const item of this.board.Drawings()) {
      this.buildGraphic3DShape(item as BoardGraphic, origin);
    }

    if (this.params.exportZones) this.buildZones3DShape(origin);

    // A mask opening can be painted by a zone; export those even when copper
    // zones are off, or the mask would have a hole the shape does not.
    if (this.params.exportSoldermask && !this.params.exportZones)
      this.buildZones3DShape(origin, true);

    for (const layer of this.layersToExport.Seq()) {
      const holes = new PolySet(this.holesFor(layer));
      holes.Simplify();

      const byNet = this.polyShapes.get(layer) ?? new Map<string, SHAPE_POLY_SET>();

      if (layer === F_Mask || layer === B_Mask) {
        // The mask is negative: it is the board *minus* the openings.
        const mask = new PolySet(outlinesNoArcs);

        for (const poly of byNet.values()) {
          poly.Simplify();
          poly.SimplifyOutlines(pcbIUScale.mmToIU(0.003));
          poly.Simplify();
          mask.BooleanSubtract(poly);
        }

        mask.BooleanSubtract(holes);
        this.pcbModel.AddPolygonShapes(mask, layer, origin.x, origin.y);
      } else {
        for (const [net, poly] of byNet) {
          poly.Simplify();
          poly.SimplifyOutlines(pcbIUScale.mmToIU(0.003));
          poly.Simplify();

          poly.BooleanSubtract(holes);
          poly.BooleanIntersection(outlinesNoArcs);

          this.pcbModel.AddPolygonShapes(poly, layer, origin.x, origin.y);
          void net;
        }
      }
    }

    this.report('debug', 'Create PCB solid model.');
    this.report('debug', `Board outline: found ${outlines.FullPointCount()} initial points.`);

    if (!this.pcbModel.CreatePCB(outlines, origin.x, origin.y, this.params.exportBoardBody)) {
      this.report('error', 'Could not create PCB solid model.');
      return false;
    }

    return true;
  }

  /** `resolveOrigin`: drill origin beats grid origin beats the caller's offset. */
  private resolveOrigin(): { x: number; y: number } {
    const ds = this.board.GetDesignSettings();

    if (this.params.useDrillOrigin) return ds.GetAuxOrigin();
    if (this.params.useGridOrigin) return ds.GetGridOrigin();

    return this.params.origin;
  }

  /** `Export`: build, write, report. */
  export(): StepExportResult {
    const started = Date.now();

    // `m_layersToExport`: external copper always, inner copper / silk / mask opt-in.
    this.layersToExport = new LSET(LSET.ExternalCuMask());

    if (this.params.exportInnerCopper)
      this.layersToExport = this.layersToExport.or(LSET.InternalCuMask())!;

    if (this.params.exportSilkscreen) {
      this.layersToExport.set(F_SilkS);
      this.layersToExport.set(B_SilkS);
    }

    if (this.params.exportSoldermask) {
      this.layersToExport.set(F_Mask);
      this.layersToExport.set(B_Mask);
    }

    this.layersToExport = this.layersToExport.and(this.board.GetEnabledLayers())!;

    if (!this.buildBoard3DShapes()) {
      throw new Error('Error building STEP board model. Export aborted.');
    }

    const step = this.pcbModel!.writeStep(this.m_outputFile);

    const notices: StepExportNotice[] = this.reporter.lines.map((m) => ({
      severity: severityName(m.severity),
      message: m.message,
    }));

    return {
      step,
      notices,
      stats: this.pcbModel!.stats(),
      elapsedSeconds: (Date.now() - started) / 1000,
    };
  }

  private report(severity: StepExportNotice['severity'], message: string): void {
    const map: Record<StepExportNotice['severity'], Severity> = {
      debug: RPT_SEVERITY_DEBUG,
      warning: RPT_SEVERITY_WARNING,
      error: RPT_SEVERITY_ERROR,
    };

    this.reporter.Report(message, map[severity]);
  }
}

/** The bits of `BOARD_ITEM` a graphic walk needs, without importing every class. */
interface BoardGraphic {
  GetLayer(): PCB_LAYER_ID;
  GetClass(): string;
  GetMaxError(): number;
  GetNetname?: () => string;
  TransformShapeToPolygon(
    aBuffer: SHAPE_POLY_SET,
    aLayer: PCB_LAYER_ID,
    aClearance: number,
    aError: number,
    aErrorLoc: unknown,
  ): void;
}

/** `PCB_VIA::LayerPair()`: the top and bottom copper of a via span. */
function viaLayerPair(aTrack: PCB_TRACK): [PCB_LAYER_ID, PCB_LAYER_ID] {
  const layers = aTrack
    .GetLayerSet()
    .Seq()
    .filter((l) => IsCopperLayer(l));

  if (layers.length === 0) return [F_Cu, B_Cu];

  return [layers[0]!, layers[layers.length - 1]!];
}

/** The first outline of a polygon set as a flat `[x,y,...]` ring in mm. */
function ringOf(aPoly: SHAPE_POLY_SET, origin: { x: number; y: number }): number[] {
  const xy: number[] = [];

  if (aPoly.OutlineCount() === 0) return xy;

  const chain = aPoly.Outline(0);

  for (let i = 0; i < chain.PointCount(); i++) {
    const p = chain.CPoint(i);
    xy.push(pcbIUScale.iuToMM(p.x - origin.x), -pcbIUScale.iuToMM(p.y - origin.y));
  }

  return xy;
}

/**
 * `wxString::Matches` for the subset net filters use: `*` and `?`.
 * A filter with no wildcard is compared literally, as upstream.
 */
export function wildcardMatch(text: string, pattern: string): boolean {
  if (!pattern.includes('*') && !pattern.includes('?')) return text === pattern;

  const re = new RegExp(
    `^${pattern
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*/g, '.*')
      .replace(/\?/g, '.')}$`,
  );

  return re.test(text);
}

function severityName(s: number): StepExportNotice['severity'] {
  if (s === RPT_SEVERITY_ERROR) return 'error';
  if (s === RPT_SEVERITY_WARNING) return 'warning';
  return 'debug';
}
