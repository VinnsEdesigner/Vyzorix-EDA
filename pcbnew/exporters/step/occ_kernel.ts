// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * The OpenCASCADE kernel seam: the only file under `exporters/step/` that names
 * an OCCT type.
 *
 * ### Why a bridge and not a rewrite
 *
 * KiCad's `step_pcb_model.cpp` (4254 lines) and `exporter_step.cpp` (1420) are
 * not geometry math. They walk a `BOARD` and decide *what* solids exist: which
 * pad gets a barrel, where copper sits in Z, whether a zone is clipped to the
 * outline. Turning a polygon into a B-rep solid is OCCT's job, upstream of them,
 * and it is the same kernel KiCad links.
 *
 * So the port keeps that split. Above this file is the decision layer, written
 * in TypeScript because it must see our `BOARD`/`PAD`/`ZONE` object model. Below
 * it is the real OpenCASCADE, compiled to WASM and called through Emscripten's
 * embind — the C++/JS bridge. `BRepAlgoAPI_Fuse` is not reimplemented here; it
 * is called.
 *
 * ### Why this file exists
 *
 * `opencascade.js@1.1.1` ships hand-written Emscripten output: overloads are
 * `_1.._N` suffixed, there is no `.d.ts`, and a wrong guess fails at run time
 * with "Tried to invoke ctor ... invalid number of parameters". Every one of
 * those guesses is made, verified and written down here exactly once, so the
 * ~4000 lines above can read like the C++ they mirror.
 *
 * Three findings that are not guessable from the headers:
 *
 * - `GC_MakeArcOfCircle_4(p1, p2, p3)` builds a 3-point arc and returns a
 *   *handle*, but `Geom_TrimmedCurve`/`Geom_Circle` handles are **not**
 *   accepted by any `BRepBuilderAPI_MakeEdge` overload in this build. Arcs
 *   therefore reach the kernel as polylines, which is what
 *   `ARC_TO_SEGMENT_MAX_ERROR_MM` already asks of KiCad's own polygon
 *   conversion. Curved copper is segmented at the same error KiCad uses.
 * - `STEPCAFControl_Writer.Perform_1(handle, TCollection_AsciiString)` is the
 *   one-shot transfer+write. `Transfer_*` refuses a numeric
 *   `STEPControl_StepModelType` (the enum is an embind register object, not a
 *   value) and would leave `Write` with nothing to write.
 * - The writer wants a `Handle_TDocStd_Document_2(doc)`, not the bare
 *   `TDocStd_Document` that `XCAFDoc_DocumentTool` accepts.
 */

/** The OCCT module object, as much of it as this port touches. */
export interface Occt {
  FS: {
    readFile(path: string, opts: { encoding: 'utf8' }): string;
    unlink(path: string): void;
  };
  // Every embind class arrives as a *constructor*, so these are declared as
  // construct signatures rather than plain methods: calling one without `new`
  // fails at run time with "Use 'new' to construct gp_Pnt_3", and typing them
  // as methods would let that mistake through the compiler.
  gp_Pnt_3: new (
    x: number,
    y: number,
    z: number,
  ) => GpPnt;
  gp_Vec_4: new (x: number, y: number, z: number) => unknown;
  gp_Dir_4: new (x: number, y: number, z: number) => unknown;
  gp_Trsf_1: new () => Trsf;
  TopLoc_Location_2: new (trsf: Trsf) => unknown;
  BRepBuilderAPI_MakeEdge_3: new (a: GpPnt, b: GpPnt) => { Edge(): TopoShape };
  BRepBuilderAPI_MakeWire_1: new () => { Add_1(edge: TopoShape): void; Wire(): TopoWire };
  BRepBuilderAPI_MakePolygon_1: new () => {
    Add_1(p: GpPnt): void;
    Close(): void;
    Wire(): TopoWire;
  };
  BRepBuilderAPI_MakeFace_15: new (wire: TopoWire, onlyPlane: boolean) => MakeFace;
  BRepPrimAPI_MakePrism_1: new (
    shape: TopoShape,
    vec: unknown,
    copy: boolean,
    canonize: boolean,
  ) => { Shape(): TopoShape };
  BRepPrimAPI_MakeBox_1: new (dx: number, dy: number, dz: number) => { Shape(): TopoShape };
  BRepAlgoAPI_Fuse_3: new (a: TopoShape, b: TopoShape) => { Shape(): TopoShape };
  BRepAlgoAPI_Cut_3: new (a: TopoShape, b: TopoShape) => { Shape(): TopoShape };
  BRepAlgoAPI_Common_3: new (a: TopoShape, b: TopoShape) => { Shape(): TopoShape };
  GProp_GProps_1: new () => { Mass(): number };
  BRepGProp: {
    VolumeProperties_1(
      s: TopoShape,
      p: unknown,
      onlyClosed: boolean,
      skipShared: boolean,
      useTriangulation: boolean,
    ): void;
  };
  Bnd_Box_1: new () => BndBox;
  BRepBndLib: { Add(shape: TopoShape, box: BndBox, useTriangulation: boolean): void };
  TDocStd_Document: new (cf: unknown) => Doc;
  TCollection_ExtendedString_2: new (s: string, isUtf8: boolean) => unknown;
  TCollection_AsciiString_2: new (s: string) => unknown;
  XCAFDoc_DocumentTool: {
    ShapeTool(l: unknown): { get(): ShapeTool };
    ColorTool(l: unknown): { get(): ColorTool };
  };
  TDataStd_Name: { Set_1(label: unknown, name: unknown): void };
  Quantity_Color_3: new (r: number, g: number, b: number, type: unknown) => unknown;
  Quantity_ColorRGBA_2: new (color: unknown) => unknown;
  Handle_TDocStd_Document_2: new (doc: Doc) => unknown;
  STEPCAFControl_Writer_1: new () => StepWriter;
}

export interface GpPnt {
  X(): number;
  Y(): number;
  Z(): number;
}

export interface Trsf {
  SetTranslationPart(v: unknown): void;
  SetRotation_1(ax1: unknown, angle: number): void;
  SetScaleFactor(s: number): void;
}

export interface MakeFace {
  Add(wire: TopoWire): void;
  IsDone(): boolean;
  Shape(): TopoShape;
}

/** A `TopoDS_Shape` — an opaque handle into the kernel's shape table. */
export type TopoShape = unknown;

/** A `TopoDS_Wire`, also usable wherever a `TopoShape` is wanted. */
export type TopoWire = { Reverse(): void };

export interface Doc {
  Main(): unknown;
}

export interface ShapeTool {
  NewShape(): unknown;
  /** Note the argument order: shape first, then the label. */
  AddShape(shape: TopoShape, label: unknown, makeAssembly: boolean): void;
  UpdateAssemblies(): void;
}

export interface ColorTool {
  /** `SetColor(label, Quantity_ColorRGBA, XCAFDoc_ColorType)`. */
  SetColor_3(label: unknown, color: unknown, type: unknown): void;
}

export interface StepWriter {
  SetNameMode(on: boolean): void;
  SetColorMode(on: boolean): void;
  SetLayerMode(on: boolean): void;
  SetPropsMode(on: boolean): void;
  SetMaterialMode(on: boolean): void;
  Perform_1(doc: unknown, filename: unknown): boolean;
}

export interface BndBox {
  CornerMin(): GpPnt;
  CornerMax(): GpPnt;
}

/** The gap tolerance `Bnd_Box` adds to each corner, in mm. */
const BOUNDS_SLOP = 1e-7;

let loaded: Promise<Occt> | null = null;

/**
 * Load the kernel once per process.
 *
 * `wasmBinary` is passed as a buffer rather than a URL because Emscripten's
 * fetch path `URL`-parses the path, which throws under Node for a plain
 * filesystem path: `TypeError: Failed to parse URL`, several frames inside
 * generated code, with nothing pointing at the real cause.
 */
export function loadOcct(loader: () => Promise<Occt>): Promise<Occt> {
  loaded ??= loader().catch((e) => {
    loaded = null; // a failed load must be retryable
    throw e;
  });
  return loaded;
}

/** True once the kernel has been loaded, so a caller can avoid paying twice. */
export function occtIsLoaded(): boolean {
  return loaded !== null;
}

/** `Quantity_TOC_RGB`, per OCCT's `Quantity_TypeOfColor.hxx`. Not exported by name here. */
const QUANTITY_TOC_RGB = 1;

/**
 * `XCAFDoc_ColorGen`: the colour applies to the whole part, which is what STEP
 * readers look for when shading an assembly. `XCAFDoc_ColorSurf` (1) would apply
 * per face and is not exported by this build either.
 */
const XCAFDOC_COLOR_GEN = 0;

/**
 * The handful of operations `step_pcb_model.ts` needs, named as the C++ names
 * them so a reader can follow both at once.
 */
export class OccKernel {
  constructor(readonly oc: Occt) {}

  pnt(x: number, y: number, z: number): GpPnt {
    return new this.oc.gp_Pnt_3(x, y, z);
  }

  vec(x: number, y: number, z: number): unknown {
    return new this.oc.gp_Vec_4(x, y, z);
  }

  /**
   * `makeWireFromChain` for a polyline given as flat `[x0,y0, x1,y1, ...]` at
   * height `z`. Points closer than `mergeMaxDist` are dropped first, which is
   * what `OCC_MAX_DISTANCE_TO_MERGE_POINTS` is for: OCCT fuses coincident
   * endpoints and a zero-length edge makes the wire invalid.
   */
  polylineWire(
    xy: readonly number[],
    z: number,
    mergeMaxDist: number,
    closed: boolean,
    reverse = false,
  ): TopoWire | null {
    const pts: GpPnt[] = [];
    let lastX = Number.NaN;
    let lastY = Number.NaN;

    for (let i = 0; i + 1 < xy.length; i += 2) {
      const x = xy[i]!;
      const y = xy[i + 1]!;

      if (!Number.isNaN(lastX) && Math.hypot(x - lastX, y - lastY) < mergeMaxDist) continue;

      pts.push(this.pnt(x, y, z));
      lastX = x;
      lastY = y;
    }

    // A closed contour that repeats its first point would give a null edge.
    if (closed && pts.length > 1) {
      const first = pts[0]!;
      const last = pts[pts.length - 1]!;
      if (Math.hypot(first.X() - last.X(), first.Y() - last.Y()) < mergeMaxDist) pts.pop();
    }

    if (pts.length < (closed ? 3 : 2)) return null;

    // A hole must wind opposite its outline or OCCT adds it instead of cutting
    // it: a 40 x 30 board with a 10 x 10 hole measured 2080 mm³ against the
    // expected 1760 before this. Upstream gets the same effect with
    // `wire.Reverse()` at the call site (`step_pcb_model.cpp`), so the
    // direction is settled here where the ring is built.
    if (closed && reverse) pts.reverse();

    const mk = new this.oc.BRepBuilderAPI_MakeWire_1();

    try {
      const n = closed ? pts.length : pts.length - 1;

      for (let i = 0; i < n; i++) {
        const a = pts[i]!;
        const b = pts[(i + 1) % pts.length]!;
        mk.Add_1(new this.oc.BRepBuilderAPI_MakeEdge_3(a, b).Edge());
      }
    } catch {
      return null;
    }

    return mk.Wire();
  }

  /**
   * A planar face: `outline` is the boundary, every later `Add` a hole.
   * `MakeFace(wire, true)` — `onlyPlane` — makes a plane face without our
   * having to hand OCCT a `Geom_Surface`.
   */
  planarFace(outline: TopoWire, holes: readonly TopoWire[] = []): MakeFace {
    const face = new this.oc.BRepBuilderAPI_MakeFace_15(outline, true);

    for (const h of holes) {
      try {
        face.Add(h);
      } catch {
        // A self-intersecting hole would abort the whole face; skipping it keeps
        // the outline, which is what KiCad's `** Hole skipped **` path does.
      }
    }

    return face;
  }

  /** `BRepPrimAPI_MakePrism`. Zero height gives the face back, as upstream. */
  prism(shape: TopoShape, dz: number): TopoShape {
    if (dz === 0) return shape;
    return new this.oc.BRepPrimAPI_MakePrism_1(shape, this.vec(0, 0, dz), true, true).Shape();
  }

  /** `BRepAlgoAPI_Fuse` on two shapes. */
  fuse(a: TopoShape, b: TopoShape): TopoShape {
    return new this.oc.BRepAlgoAPI_Fuse_3(a, b).Shape();
  }

  /**
   * `fuseShapesOrCompound`: fold a list into one shape.
   *
   * Folding pairwise is O(n) OCCT calls rather than the single multi-argument
   * `SetArguments`/`Build` upstream uses — this build does not bind the
   * `NCollection_List` those take. It is slower per call but has the same
   * effect, and it matters: 400 separate solids took 4.8 s to write as 7 MB of
   * STEP, because the writer emits a full B-rep for each. One fused solid emits
   * the exterior once.
   *
   * A shape that fails to fuse is dropped rather than aborting the export —
   * `fuseShapesOrCompound` falls back the same way.
   */
  fuseAll(shapes: readonly TopoShape[]): TopoShape | null {
    if (shapes.length === 0) return null;
    if (shapes.length === 1) return shapes[0]!;

    let acc: TopoShape | null = null;

    for (const s of shapes) {
      if (acc === null) {
        acc = s;
        continue;
      }

      try {
        const fused = this.fuse(acc, s);
        if (fused && !(fused as { IsNull?: () => boolean }).IsNull?.()) acc = fused;
      } catch {
        // Keep the accumulator; a partial fuse beats no solid at all.
      }
    }

    return acc;
  }

  cut(a: TopoShape, b: TopoShape): TopoShape {
    return new this.oc.BRepAlgoAPI_Cut_3(a, b).Shape();
  }

  common(a: TopoShape, b: TopoShape): TopoShape {
    return new this.oc.BRepAlgoAPI_Common_3(a, b).Shape();
  }

  /** A cuboid in mm. */
  box(dx: number, dy: number, dz: number): TopoShape {
    return new this.oc.BRepPrimAPI_MakeBox_1(dx, dy, dz).Shape();
  }

  /** Signed volume in mm³ — the test suite's ground truth for "did it build". */
  volume(shape: TopoShape): number {
    const props = new this.oc.GProp_GProps_1();
    this.oc.BRepGProp.VolumeProperties_1(shape, props, false, false, false);
    return props.Mass();
  }

  /**
   * Axis-aligned bounds in mm as `[minX, minY, minZ, maxX, maxY, maxZ]`.
   *
   * `Bnd_Box::Get` is bound as six by-reference doubles and is unusable from
   * JS; `CornerMin`/`CornerMax` return `gp_Pnt`s and are what this uses. The
   * kernel pads both corners by its gap tolerance, so it is shaved off before
   * returning — a 20 mm board must measure 20 mm.
   */
  bounds(shape: TopoShape): [number, number, number, number, number, number] {
    const box = new this.oc.Bnd_Box_1();
    this.oc.BRepBndLib.Add(shape, box, false);
    const mn = box.CornerMin();
    const mx = box.CornerMax();
    return [
      mn.X() + BOUNDS_SLOP,
      mn.Y() + BOUNDS_SLOP,
      mn.Z() + BOUNDS_SLOP,
      mx.X() - BOUNDS_SLOP,
      mx.Y() - BOUNDS_SLOP,
      mx.Z() - BOUNDS_SLOP,
    ];
  }

  /**
   * Build an XCAF document holding named, coloured shapes and write it as STEP.
   * Returns the file's text.
   *
   * This is `STEP_PCB_MODEL::WriteSTEP`'s tail: the assembly tree, the colour
   * tool and the writer. `Perform_1` does transfer and write in one call; see
   * the header for why `Transfer_*` is not usable here.
   */
  writeStepAssembly(
    productName: string,
    solids: readonly { shape: TopoShape; name: string; rgb?: [number, number, number] }[],
    outPath: string,
  ): string {
    const oc = this.oc;
    const doc = new oc.TDocStd_Document(new oc.TCollection_ExtendedString_2('MDTV-XCAF', true));
    const shapeTool = oc.XCAFDoc_DocumentTool.ShapeTool(doc.Main()).get();
    const colorTool = oc.XCAFDoc_DocumentTool.ColorTool(doc.Main()).get();

    for (const s of solids) {
      const label = shapeTool.NewShape();
      shapeTool.AddShape(s.shape, label, false);
      oc.TDataStd_Name.Set_1(label, new oc.TCollection_ExtendedString_2(s.name, true));

      if (s.rgb) {
        const color = new oc.Quantity_Color_3(s.rgb[0], s.rgb[1], s.rgb[2], QUANTITY_TOC_RGB);
        const rgba = new oc.Quantity_ColorRGBA_2(color);
        // XCAFDoc_ColorGen: a colour for the whole part rather than one face.
        colorTool.SetColor_3(label, rgba, XCAFDOC_COLOR_GEN);
      }
    }

    shapeTool.UpdateAssemblies();

    const writer = new oc.STEPCAFControl_Writer_1();
    writer.SetNameMode(true);
    writer.SetColorMode(true);
    writer.SetLayerMode(false);
    writer.SetPropsMode(false);
    writer.SetMaterialMode(false);

    const handle = new oc.Handle_TDocStd_Document_2(doc);
    const filename = new oc.TCollection_AsciiString_2(outPath);
    const ok = writer.Perform_1(handle, filename);

    if (!ok) throw new Error(`OpenCASCADE could not write ${outPath}`);

    try {
      return oc.FS.readFile(outPath, { encoding: 'utf8' });
    } finally {
      try {
        oc.FS.unlink(outPath);
      } catch {
        // The temp file lives in the WASM memory filesystem; failing to remove
        // it leaks a few hundred kilobytes until the process exits.
      }
    }
  }
}

let kernel: Promise<OccKernel> | null = null;

/**
 * The shared kernel instance. Callers await this rather than each constructing
 * their own — the WASM heap is 64 MB at start and one instance per export would
 * allocate it again for every board.
 */
export function occKernel(loader: () => Promise<Occt>): Promise<OccKernel> {
  kernel ??= loadOcct(loader)
    .then((oc) => new OccKernel(oc))
    .catch((e) => {
      kernel = null;
      throw e;
    });
  return kernel;
}

/**
 * Turn the shipped Emscripten loader into a CommonJS one.
 *
 * `opencascade.js` ships `dist/opencascade.wasm.js` ending in an ESM
 * `export default`, while the code inside it is CommonJS and uses `__dirname`.
 * Reading it as ESM under Node therefore fails with "Cannot determine intended
 * module format"; rewriting that one line makes it loadable through
 * `createRequire`. It is two lines of string surgery, kept here beside the
 * kernel rather than in the server, so the browser loader and the Node loader
 * share exactly one copy of it.
 */
const ESM_EXPORT_RE = /export default opencascade;\s*$/;

export function toCommonJsSource(source: string): string {
  if (!ESM_EXPORT_RE.test(source)) {
    throw new Error(
      'opencascade.wasm.js does not end in the expected export; check the installed version',
    );
  }
  return source.replace(ESM_EXPORT_RE, 'module.exports = opencascade;');
}
