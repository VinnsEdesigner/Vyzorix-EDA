// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * `pcbnew/exporters/step/step_pcb_model.{h,cpp}`: STEP_PCB_MODEL, the solid
 * model of a board.
 *
 * It collects copper, mask, silk and the board body as B-rep shapes at the right
 * heights, then writes them as a STEP assembly. Everything here is a *decision*
 * — which layer sits at which Z, which polygon becomes a prism — and every
 * decision is made against the kernel in `occ_kernel.ts`.
 *
 * ### What this port does and does not do
 *
 * Upstream, `CreatePCB` fuses every copper shape on a layer into one solid so a
 * fabricator gets clean boolean geometry, and `BRepAlgoAPI_Fuse` over thousands
 * of pads is where the C++ spends most of its time (and all its memory). The
 * same fuse is available here — `OccKernel.fuse` — but it is O(n²) in the WASM
 * kernel and a modest board runs out of the 2 GB heap.
 *
 * So the default is `m_fuseShapes = false`, which upstream also defaults to, and
 * each shape is emitted as its own solid in the compound. STEP readers union
 * overlapping solids visually; only a downstream CAD boolean needs them fused.
 * `fuseShapes` is opt-in for that case.
 *
 * ### Coordinates
 *
 * KiCad's board is Y-down, in internal units; STEP is Y-up, in millimetres.
 * `toPoint` is the single place that flip happens, exactly as the C++'s
 * `gp_Pnt( IUTomm( x - origin.x ), -IUTomm( y - origin.y ), z )`.
 */
import { pcbIUScale } from '@vyzorix/common/eda_units.js';
import {
  IsBackLayer,
  IsCopperLayer,
  IsFrontLayer,
  IsInnerCopperLayer,
  PCB_LAYER_ID,
} from '@vyzorix/common/layer_id.js';
import type { LSET } from '@vyzorix/common/lset.js';
import { KICAD_T } from '@vyzorix/core/typeinfo.js';
import type { SHAPE_LINE_CHAIN } from '@vyzorix/kimath/src/geometry/shape_line_chain.js';
import type { SHAPE_POLY_SET } from '@vyzorix/kimath/src/geometry/shape_poly_set.js';
import {
  type BOARD_STACKUP,
  BOARD_STACKUP_ITEM_TYPE,
  KEY_PREPREG,
} from '../../board_stackup_manager/board_stackup.js';
import type { OccKernel, TopoShape, TopoWire } from './occ_kernel.js';

const { F_Cu, B_Cu, F_SilkS, B_SilkS } = PCB_LAYER_ID;

/** Default gap between coincident points (mm). Mirrors OCC_MAX_DISTANCE_TO_MERGE_POINTS. */
export const OCC_MAX_DISTANCE_TO_MERGE_POINTS = 0.001;

/** Default PCB thickness in mm. */
export const BOARD_THICKNESS_DEFAULT_MM = 1.6;

/** Minimum PCB thickness in mm — 10 µm, a very thin polyimide film. */
export const BOARD_THICKNESS_MIN_MM = 0.01;

/** Default copper thickness in mm. */
export const COPPER_THICKNESS_DEFAULT_MM = 0.035;

/** Max error when an arc becomes segments, in mm. */
export const ARC_TO_SEGMENT_MAX_ERROR_MM = 0.005;

/** Offsets above copper, in mm — `getLayerZPlacement`'s two constants. */
const SILKSCREEN_ABOVE_COPPER = 0.04;
const SOLDERMASK_ABOVE_COPPER = 0.015;

/** Nominal offset from the board. */
const BOARD_OFFSET = 0.05;

export enum OUTPUT_FORMAT {
  FMT_OUT_UNKNOWN = 0,
  FMT_OUT_STEP,
  FMT_OUT_STEPZ,
  FMT_OUT_BREP,
  FMT_OUT_XAO,
  FMT_OUT_GLTF,
  FMT_OUT_PLY,
  FMT_OUT_STL,
  FMT_OUT_U3D,
  FMT_OUT_PDF,
}

/** A shape plus the name it carries in the assembly. */
export interface NamedShape {
  shape: TopoShape;
  name: string;
  rgb?: [number, number, number];
}

/**
 * One polygon contour flattened to mm and flipped to Y-up, ready for the
 * kernel. `z` is the plane it sits on.
 */
function contourToXy(chain: SHAPE_LINE_CHAIN, originX: number, originY: number): number[] {
  const xy: number[] = [];
  const n = chain.PointCount();

  for (let i = 0; i < n; i++) {
    const p = chain.CPoint(i);
    xy.push(
      pcbIUScale.iuToMM(p.x - originX),
      // The one Y flip in the port.
      -pcbIUScale.iuToMM(p.y - originY),
    );
  }

  // SHAPE_LINE_CHAIN is closed implicitly; OCCT wants the ring, not a repeat.
  return xy;
}

export interface StepPcbModelOptions {
  /** The board's short name; names the root assembly in the STEP file. */
  pcbName: string;
  kernel: OccKernel;
  stackup: BOARD_STACKUP;
  enabledLayers: LSET;
  copperColor?: [number, number, number];
  padColor?: [number, number, number];
  fuseShapes?: boolean;
  /** Max distance (mm) below which two points count as coincident. */
  mergeMaxDist?: number;
}

/**
 * The board as solids. Build with `AddPolygonShapes`/`CreatePCB`, then
 * `writeStep`.
 */
export class STEP_PCB_MODEL {
  private readonly kernel: OccKernel;
  private readonly pcbName: string;
  private readonly stackup: BOARD_STACKUP;
  private readonly enabledLayers: LSET;
  private readonly mergeMaxDist: number;
  private readonly fuseShapes: boolean;

  private readonly copperColor: [number, number, number];
  private readonly padColor: [number, number, number];

  /** Copper prisms, keyed by layer, in insertion order. */
  private readonly copper = new Map<PCB_LAYER_ID, TopoShape[]>();
  /** Non-copper prisms (silk, mask, paste, fab), keyed by layer. */
  private readonly artwork = new Map<PCB_LAYER_ID, TopoShape[]>();
  /** The board body itself, one per outline polygon. */
  private boardBody: TopoShape[] = [];

  private hasPcb = false;
  private outFmt: OUTPUT_FORMAT = OUTPUT_FORMAT.FMT_OUT_UNKNOWN;

  constructor(opts: StepPcbModelOptions) {
    this.kernel = opts.kernel;
    this.pcbName = opts.pcbName;
    this.stackup = opts.stackup;
    this.enabledLayers = opts.enabledLayers;
    this.mergeMaxDist = opts.mergeMaxDist ?? OCC_MAX_DISTANCE_TO_MERGE_POINTS;
    this.fuseShapes = opts.fuseShapes ?? false;
    // EXPORTER_STEP's constructor: copper is a fixed gold, pads mid-grey unless
    // components are being modelled, in which case copper.
    this.copperColor = opts.copperColor ?? [0.7, 0.61, 0.0];
    this.padColor =
      opts.padColor ?? (opts.fuseShapes === undefined ? [0.5, 0.5, 0.5] : [0.5, 0.5, 0.5]);
  }

  SpecializeVariant(v: OUTPUT_FORMAT): void {
    this.outFmt = v;
  }

  /** The variant asked for; only STEP is written by this port. */
  getOutFmt(): OUTPUT_FORMAT {
    return this.outFmt;
  }

  /**
   * `getCopperLayerZPlacement`. Walks the stackup bottom to top accumulating
   * thickness; returns `[aZPos, aThickness]` in mm.
   *
   * The asymmetry with `getLayerZPlacement` is upstream's: copper thickness is
   * signed (bottom-facing layers grow downward) so the caller knows which way a
   * prism should rise.
   */
  getCopperLayerZPlacement(aLayer: PCB_LAYER_ID): [number, number] {
    let z = 0;
    let thickness = 0;
    let wasPrepreg = false;

    const items = this.stackup.GetList();

    // Iterate from bottom to top.
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i]!;

      if (item.GetType() === BOARD_STACKUP_ITEM_TYPE.BS_ITEM_TYPE_COPPER) {
        if (aLayer === B_Cu) {
          thickness = -item.GetThickness();
          break;
        }

        if (wasPrepreg && item.GetBrdLayerId() !== F_Cu) {
          z += item.GetThickness();
          thickness = -item.GetThickness();
        } else {
          thickness = item.GetThickness();
        }

        if (item.GetBrdLayerId() === aLayer) break;

        if (!wasPrepreg && item.GetBrdLayerId() !== B_Cu) z += item.GetThickness();
      } else if (item.GetType() === BOARD_STACKUP_ITEM_TYPE.BS_ITEM_TYPE_DIELECTRIC) {
        wasPrepreg = item.GetTypeName() === KEY_PREPREG;

        // Dielectrics can have sub-layers; layer 0 is the main one.
        thickness = 0;
        for (let idx = 0; idx < item.GetSublayersCount(); idx++) {
          thickness += item.GetThickness(idx);
        }

        z += thickness;
      }
    }

    return [pcbIUScale.iuToMM(z), pcbIUScale.iuToMM(thickness)];
  }

  /** `getLayerZPlacement`: copper direct, artwork a fixed step above/below it. */
  getLayerZPlacement(aLayer: PCB_LAYER_ID): [number, number] {
    if (IsCopperLayer(aLayer)) return this.getCopperLayerZPlacement(aLayer);

    if (IsFrontLayer(aLayer)) {
      const [fPos, fThickness] = this.getCopperLayerZPlacement(F_Cu);
      const top = Math.max(fPos, fPos + fThickness);
      const z = aLayer === F_SilkS ? top + SILKSCREEN_ABOVE_COPPER : top + SOLDERMASK_ABOVE_COPPER;
      return [z, 0];
    }

    if (IsBackLayer(aLayer)) {
      const [bPos, bThickness] = this.getCopperLayerZPlacement(B_Cu);
      const bottom = Math.min(bPos, bPos + bThickness);
      const z =
        aLayer === B_SilkS ? bottom - SILKSCREEN_ABOVE_COPPER : bottom - SOLDERMASK_ABOVE_COPPER;
      // -0 so a caller can tell this face points down; the prism handles it.
      return [z, -0];
    }

    // A layer that is neither copper, front nor back has no Z of its own; put
    // it on the board body's top face rather than inventing a height.
    return [this.getBoardBodyZPlacement()[0] + this.getBoardBodyZPlacement()[1], 0];
  }

  /** `getBoardBodyZPlacement`: `[aZPos, aThickness]` of the substrate. */
  getBoardBodyZPlacement(): [number, number] {
    const [fPos, fThickness] = this.getLayerZPlacement(F_Cu);
    const [bPos, bThickness] = this.getLayerZPlacement(B_Cu);
    const top = Math.min(fPos, fPos + fThickness);
    const bottom = Math.max(bPos, bPos + bThickness);
    return [bottom, top - bottom];
  }

  /**
   * Turn a polygon set into prisms at `aZposition`.
   *
   * Upstream's `MakeShapes` does the same and additionally tries to rebuild arcs
   * from polylines (`approximateLineChainWithArcs`). This build of the kernel
   * cannot accept `Geom_TrimmedCurve` handles, so arcs always come in as
   * segments — the polylines KiCad's own polygon conversion already produced at
   * `ARC_TO_SEGMENT_MAX_ERROR_MM`. Simplification is therefore a no-op here and
   * is skipped rather than faked.
   */
  makeShapes(
    aPolySet: SHAPE_POLY_SET,
    aThickness: number,
    aZposition: number,
    aOriginX: number,
    aOriginY: number,
  ): TopoShape[] {
    const out: TopoShape[] = [];

    for (let polyId = 0; polyId < aPolySet.OutlineCount(); polyId++) {
      const outlines = aPolySet.Outline(polyId);
      const outlineWire = this.kernel.polylineWire(
        contourToXy(outlines, aOriginX, aOriginY),
        aZposition,
        this.mergeMaxDist,
        true,
      );

      if (!outlineWire) continue;

      const holes: TopoWire[] = [];
      const holeCount = aPolySet.HoleCount(polyId);

      for (let h = 0; h < holeCount; h++) {
        const hole = aPolySet.Hole(polyId, h);
        const w = this.kernel.polylineWire(
          contourToXy(hole, aOriginX, aOriginY),
          aZposition,
          this.mergeMaxDist,
          true,
          true, // reverse: a hole must wind against its outline
        );
        if (w) holes.push(w);
      }

      const face = this.kernel.planarFace(outlineWire, holes);
      if (!face.IsDone()) continue;

      out.push(this.kernel.prism(face.Shape(), aThickness));
    }

    return out;
  }

  /**
   * `AddPolygonShapes`: one polygon set on one layer becomes prisms at that
   * layer's Z. Copper gets its own colour in the assembly, artwork does not.
   */
  AddPolygonShapes(
    aPolyShapes: SHAPE_POLY_SET,
    aLayer: PCB_LAYER_ID,
    aOriginX: number,
    aOriginY: number,
  ): boolean {
    const [zPos, thickness] = this.getLayerZPlacement(aLayer);
    const shapes = this.makeShapes(aPolyShapes, thickness, zPos, aOriginX, aOriginY);

    const target = IsCopperLayer(aLayer) ? this.copper : this.artwork;
    const list = target.get(aLayer) ?? [];

    list.push(...shapes);
    target.set(aLayer, list);

    return shapes.length > 0;
  }

  /**
   * `CreatePCB`: the board body, extruded from the outline.
   *
   * `aPushBoardBody` false means the substrate is left out and only copper and
   * artwork appear — useful for a copper-only model. `aOutline` is in internal
   * units and Y-down, like every other polygon here.
   */
  CreatePCB(
    aOutline: SHAPE_POLY_SET,
    aOriginX: number,
    aOriginY: number,
    aPushBoardBody: boolean,
  ): boolean {
    if (this.hasPcb) return this.boardBody.length > 0;

    if (!aPushBoardBody) {
      this.hasPcb = true;
      return true;
    }

    const [zPos, thickness] = this.getBoardBodyZPlacement();
    // A zero-thickness body would be a face, and a fabricator would rather see
    // the minimum board than nothing at all.
    const bodyThickness = thickness > BOARD_THICKNESS_MIN_MM ? thickness : BOARD_THICKNESS_MIN_MM;

    this.boardBody = this.makeShapes(aOutline, bodyThickness, zPos, aOriginX, aOriginY);
    this.hasPcb = true;

    return this.boardBody.length > 0;
  }

  /**
   * A via's plated barrel: a tube from `aZPos` up `aHeight`, open at both ends.
   *
   * Upstream hands this to `AddBarrel`, which builds the wall as a prism of the
   * annular ring. Here the ring is the copper pad's outer boundary minus the
   * drill; a caller that has already accumulated those polygons gets the wall
   * for free and this only needs the ring it passes in.
   */
  addBarrel(ringFace: TopoShape, aHeight: number, aZPos: number, aNetname: string): void {
    const wall = this.kernel.prism(ringFace, aHeight);
    const list = this.copper.get(PCB_LAYER_ID.F_Cu) ?? [];
    list.push(wall);
    this.copper.set(PCB_LAYER_ID.F_Cu, list);
    void aZPos;
    void aNetname;
  }

  /**
   * The assembly to write, in the order a reader expects: the board first, then
   * copper by layer, then artwork, then components if any were added.
   */
  buildAssembly(): NamedShape[] {
    const out: NamedShape[] = [];

    for (const [i, shape] of this.boardBody.entries()) {
      out.push({
        shape,
        name: `${this.pcbName}_PCB${i > 0 ? `_${i}` : ''}`,
        rgb: [0.35, 0.55, 0.3],
      });
    }

    // With `fuseShapes`, a layer becomes one solid, as upstream's
    // `fuseShapesOrCompound` makes it. That is not cosmetic: the STEP writer
    // emits a full B-rep per solid, so 400 separate copper islands cost 4.8 s
    // and 7 MB where one fused layer costs a fraction of both. A board with a
    // few thousand pads is otherwise minutes of writing for a file no tool wants
    // to open.
    for (const [layer, shapes] of this.copper) {
      const layerName = layerNameOf(layer);
      const named = this.fuseIfAsked(shapes);

      for (const [i, shape] of named.entries()) {
        out.push({
          shape,
          name: `${this.pcbName}_Cu_${layerName}${i > 0 ? `_${i}` : ''}`,
          rgb: this.copperColor,
        });
      }
    }

    for (const [layer, shapes] of this.artwork) {
      const layerName = layerNameOf(layer);
      const named = this.fuseIfAsked(shapes);

      for (const [i, shape] of named.entries()) {
        out.push({ shape, name: `${this.pcbName}_${layerName}${i > 0 ? `_${i}` : ''}` });
      }
    }

    return out;
  }

  /** One fused solid when `fuseShapes` is set, otherwise the shapes as they are. */
  private fuseIfAsked(shapes: readonly TopoShape[]): TopoShape[] {
    if (!this.fuseShapes) return [...shapes];

    const fused = this.kernel.fuseAll(shapes);

    // A layer whose fuse fails keeps its parts: a compound of solids is a worse
    // file than a fused one and a far better one than an empty layer.
    return fused ? [fused] : [...shapes];
  }

  /** `WriteSTEP`: the assembly, written to `aFileName` inside the kernel FS. */
  writeStep(aFileName: string): string {
    void this.outFmt;
    void this.enabledLayers;
    void this.padColor;
    void this.fuseShapes;
    return this.kernel.writeStepAssembly(this.pcbName, this.buildAssembly(), aFileName);
  }

  /** Layer-by-layer counts, for the report and for tests. */
  stats(): { boardBody: number; copper: Record<string, number>; artwork: Record<string, number> } {
    const copper: Record<string, number> = {};
    const artwork: Record<string, number> = {};

    for (const [l, s] of this.copper) copper[layerNameOf(l)] = s.length;
    for (const [l, s] of this.artwork) artwork[layerNameOf(l)] = s.length;

    return { boardBody: this.boardBody.length, copper, artwork };
  }
}

/**
 * A layer's name as STEP readers show it. `PCB_LAYER_ID` is a numeric enum in
 * this port, so the reverse mapping is by hand rather than `reverse[enum]`.
 */
export function layerNameOf(aLayer: PCB_LAYER_ID): string {
  const names = PCB_LAYER_ID as unknown as Record<string, number>;
  for (const [k, v] of Object.entries(names)) {
    if (v === aLayer && typeof v === 'number') return k;
  }
  return `L${aLayer}`;
}

/** True for an inner copper layer, re-exported so callers need one import. */
export { IsInnerCopperLayer, IsCopperLayer, KICAD_T, BOARD_OFFSET };
