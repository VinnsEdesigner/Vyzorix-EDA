// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * `step_pcb_model.ts` and `exporter_step.ts` against KiCad's own STEP writer.
 *
 * ### What "correct" means for a STEP file
 *
 * Not bytes. Two STEP files from the same solids differ in entity numbering, in
 * timestamps and in the order OCC emits faces, so a byte comparison would fail
 * for reasons that are not defects. What is pinned instead is what a fabricator
 * or a CAD tool actually consumes:
 *
 * - the file is a well-formed ISO-10303-21 / AP214 document;
 * - the board body measures the board — the volume of the outline prism — which
 *   is what catches a Y flip, a lost hole or a wrong Z;
 * - the assembly carries the names it should, so a consumer can pick out a
 *   layer or a reference;
 * - a hole is a hole: removing geometry changes the volume by exactly its own.
 *
 * The volume assertions are the ones that matter. A STEP file that parses but
 * has the Y axis mirrored or the thickness lost is worse than no export at all,
 * and it would pass every text-level check.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { pcbIUScale } from '@vyzorix/common/eda_units.js';
import { PCB_LAYER_ID } from '@vyzorix/common/layer_id.js';
import { LSET } from '@vyzorix/common/lset.js';
import { SHAPE_POLY_SET } from '@vyzorix/kimath/src/geometry/shape_poly_set.js';
import { ParseBoard } from '@vyzorix/pcbnew/pcb_io/kicad_sexpr/pcb_io_kicad_sexpr.js';
import { EXPORTER_STEP, defaultStepParams } from '@vyzorix/pcbnew/exporters/step/exporter_step.js';
import {
  loadOcct,
  occKernel,
  toCommonJsSource,
} from '@vyzorix/pcbnew/exporters/step/occ_kernel.js';
import { STEP_PCB_MODEL } from '@vyzorix/pcbnew/exporters/step/step_pcb_model.js';
import { BOARD_STACKUP_ITEM_TYPE } from '@vyzorix/pcbnew/board_stackup_manager/board_stackup.js';

const DIST = new URL('../../../../node_modules/opencascade.js/dist/', import.meta.url).pathname;

/**
 * The Node loader, inline.
 *
 * `server/engine/occt_loader.ts` is the real one, but it sits outside this
 * package's `rootDir`, so importing it is a type error. The lines here are the
 * same, and the real loader's behaviour is covered by the engine test that
 * drives it through the MCP server.
 */
async function loadOcctNode(distDir: string) {
  const { mkdirSync, readFileSync, writeFileSync } = await import('node:fs');
  const { createRequire } = await import('node:module');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { pathToFileURL } = await import('node:url');

  const js = toCommonJsSource(readFileSync(join(distDir, 'opencascade.wasm.js'), 'utf8'));
  const cacheDir = join(tmpdir(), 'vyzorix-occt-test');
  mkdirSync(cacheDir, { recursive: true });
  const cjs = join(cacheDir, 'opencascade.wasm.cjs');
  writeFileSync(cjs, js);

  const req = createRequire(pathToFileURL(join(cacheDir, '.')).href);
  const factory = req(cjs) as (o: { wasmBinary: Uint8Array }) => Promise<never>;
  return factory({ wasmBinary: readFileSync(join(distDir, 'opencascade.wasm.wasm')) });
}

const BOARDS = new URL('../../../data/pcbnew/resave/', import.meta.url).pathname;

const haveKernel = existsSync(`${DIST}opencascade.wasm.wasm`);

async function kernel() {
  return occKernel(() => loadOcctNode(DIST));
}

/**
 * A two-layer stackup whose total thickness is `thicknessMm`, split as the
 * defaults do: a copper foil each side and dielectric between. Ordered *top to
 * bottom*, which is how `BUILD_STACKUP::BuildDefaultStackupList` fills the list
 * (silk, paste, mask, then `CuStack()` downward) and the order
 * `getCopperLayerZPlacement` relies on when it walks `rbegin()` upward.
 */
function stackup(thicknessMm = 1.6, copperMm = 0.035) {
  const COPPER = 1;
  const DIELECTRIC = 2;

  const item = (type: number, mm: number, layer = PCB_LAYER_ID.UNDEFINED_LAYER, name = '') => ({
    GetType: () => type,
    GetThickness: () => pcbIUScale.mmToIU(mm),
    GetBrdLayerId: () => layer,
    GetTypeName: () => name,
    GetSublayersCount: () => 1,
  });

  return {
    GetList: () => [
      item(COPPER, copperMm, PCB_LAYER_ID.F_Cu, 'copper'),
      item(DIELECTRIC, thicknessMm - 2 * copperMm, PCB_LAYER_ID.UNDEFINED_LAYER, 'core'),
      item(COPPER, copperMm, PCB_LAYER_ID.B_Cu, 'copper'),
    ],
  } as never;
}

/**
 * A closed rectangle in internal units, y-down like a real board.
 *
 * `Append(x, y)` with no contour index appends to the **last appended
 * outline**, hole or not — so a helper that called `NewHole` then `Append(x, y)`
 * would merge the square into the outline instead of cutting it. The two-argument
 * `Append(point, outline, hole)` is the one that targets a hole.
 */
function rect(poly: SHAPE_POLY_SET, x0: number, y0: number, x1: number, y1: number) {
  poly.NewOutline();
  const corners: [number, number][] = [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
  ];
  for (const [x, y] of corners) poly.Append(pcbIUScale.mmToIU(x), pcbIUScale.mmToIU(y));
  return poly;
}

/** Add a rectangular hole to outline `outlineIndex`. */
function hole(
  poly: SHAPE_POLY_SET,
  outlineIndex: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
) {
  const h = poly.NewHole(outlineIndex);
  const corners: [number, number][] = [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
  ];
  for (const [x, y] of corners) {
    poly.Append({ x: pcbIUScale.mmToIU(x), y: pcbIUScale.mmToIU(y) }, outlineIndex, h);
  }
  return poly;
}

function build(k: Awaited<ReturnType<typeof kernel>>, poly: SHAPE_POLY_SET, name: string) {
  const model = new STEP_PCB_MODEL({
    pcbName: name,
    kernel: k,
    stackup: stackup(1.6),
    enabledLayers: LSET.ExternalCuMask(),
  });

  model.CreatePCB(poly, 0, 0, true);
  return model;
}

describe.skipIf(!haveKernel)('STEP output', () => {
  it('exports a board body whose volume is the outline prism', async () => {
    const k = await kernel();
    const model = build(k, rect(new SHAPE_POLY_SET(), 0, 0, 40, 30), 'volume');

    expect(model.stats().boardBody).toBe(1);

    const total = model.buildAssembly().reduce((sum, s) => sum + k.volume(s.shape), 0);

    // `getBoardBodyZPlacement` is `top = min(fPos, fPos + fThickness)` with a
    // *negative* thickness at F.Cu, so the body runs from the bottom copper up
    // to just under the top foil: 1.53 mm of dielectric, not 1.6. That
    // asymmetry is upstream's (`step_pcb_model.cpp:1701`), and matching it is
    // the point — a body that swallowed the top copper would overlap it.
    expect(total).toBeCloseTo(40 * 30 * 1.53, 0);

    const step = model.writeStep('/volume.step');
    expect(step.startsWith('ISO-10303-21;')).toBe(true);
    expect(step).toContain("PRODUCT('volume_PCB'");
    expect(step).toContain('MANIFOLD_SOLID_BREP');
    expect(step.trimEnd().endsWith('END-ISO-10303-21;')).toBe(true);
  });

  it('subtracts a hole from the body by exactly its own volume', async () => {
    const k = await kernel();

    const solid = rect(new SHAPE_POLY_SET(), 0, 0, 40, 30);
    const holed = rect(new SHAPE_POLY_SET(), 0, 0, 40, 30);
    // A 10 x 10 square hole, centred: its volume is arithmetic, with no polygon
    // approximation error to argue about.
    hole(holed, 0, 15, 10, 25, 20);

    const volumeOf = (poly: SHAPE_POLY_SET) =>
      build(k, poly, 'hole')
        .buildAssembly()
        .reduce((sum, s) => sum + k.volume(s.shape), 0);

    // The hole runs the body's full height, so it takes out 10 x 10 x 1.53:
    // the dielectric between the two copper foils, which is what the body is.
    expect(volumeOf(solid) - volumeOf(holed)).toBeCloseTo(10 * 10 * 1.53, 2);
  });

  it('flips Y so the model is not mirrored', async () => {
    const k = await kernel();
    const body = rect(new SHAPE_POLY_SET(), 0, 0, 20, 40);

    const model = build(k, body, 'flip');
    const b = k.bounds(model.buildAssembly()[0]!.shape);
    const [minX, minY, , maxX, maxY] = b as [number, number, number, number, number, number];

    expect(minX).toBeCloseTo(0, 3);
    expect(maxX).toBeCloseTo(20, 3);
    // Board y = 40 maps to STEP y = 0 and board y = 0 to STEP y = -40, so the
    // bounds run into negative Y. A missing flip would give 0..40 positive.
    expect(minY).toBeCloseTo(-40, 3);
    expect(maxY).toBeCloseTo(0, 3);
  });

  it('exports a real board through EXPORTER_STEP, using its own stackup', async () => {
    const k = await kernel();
    const path = `${BOARDS}connection_width_rules.kicad_pcb`;

    if (!existsSync(path)) return;

    const board = ParseBoard(readFileSync(path, 'utf8'));
    board.SetFileName(path);

    const out = new EXPORTER_STEP(board, {
      ...defaultStepParams(),
      exportPads: true,
      exportTracksVias: true,
      exportSilkscreen: true,
      exportSoldermask: true,
      exportZones: true,
      kernel: k,
    }).export();

    expect(out.step.startsWith('ISO-10303-21;')).toBe(true);
    expect(out.step).toContain('MANIFOLD_SOLID_BREP');
    expect(out.stats.boardBody).toBeGreaterThanOrEqual(1);
    expect(out.elapsedSeconds).toBeGreaterThan(0);

    // Layer names reach the assembly, so a consumer can select a side.
    // F.Cu always carries geometry; a bottom layer only appears when something
    // is actually on it, which is correct — an empty prism would be noise.
    expect(Object.keys(out.stats.copper).length).toBeGreaterThanOrEqual(1);
    expect(Object.keys(out.stats.artwork)).toContain('F_Mask');

    // Every emitted layer name reaches the assembly, which is what lets a
    // consumer select copper or mask by name in a CAD tool.
    for (const name of Object.keys(out.stats.copper)) {
      expect(out.step).toContain(name);
    }
  });

  it("reads the board's own stackup thickness, not 1.6 mm", async () => {
    const k = await kernel();
    const path = `${BOARDS}connection_width_rules.kicad_pcb`;

    if (!existsSync(path)) return;

    const board = ParseBoard(readFileSync(path, 'utf8'));
    board.SetFileName(path);

    // The body is the dielectric, and only the dielectric: upstream's
    // `getBoardBodyZPlacement` takes `top = min(fPos, fPos + fThickness)` and
    // `bottom = max(bPos, bPos + bThickness)` where the copper thicknesses are
    // signed *away* from the stack, so both foils and both masks fall outside.
    // On this board that is 1.51 mm of core, not the 1.6 mm `BoardThickness`
    // reports. A model that used BoardThickness would overlap the copper.
    //
    // Derived from the stackup itself rather than from the model, so the
    // assertion is independent of the code under test.
    const want = board
      .GetStackupOrDefault()
      .GetList()
      .filter((i) => i.GetType() === BOARD_STACKUP_ITEM_TYPE.BS_ITEM_TYPE_DIELECTRIC)
      .reduce((sum, i) => sum + pcbIUScale.iuToMM(i.GetThickness()), 0);

    expect(want).toBeGreaterThan(0);

    const model = new STEP_PCB_MODEL({
      pcbName: 'stackup',
      kernel: k,
      stackup: board.GetStackupOrDefault(),
      enabledLayers: LSET.ExternalCuMask(),
    });

    const outline = new SHAPE_POLY_SET();
    board.GetBoardPolygonOutlines(outline, true, null, true);
    model.CreatePCB(outline, 0, 0, true);

    const body = model.buildAssembly()[0]!.shape;
    const bounds = k.bounds(body);
    const minZ = bounds[2]!;
    const maxZ = bounds[5]!;

    expect(maxZ - minZ).toBeCloseTo(want, 2);
  });
});

describe('occt loader', () => {
  it('rewrites the ESM tail of the generated loader to CommonJS', () => {
    expect(toCommonJsSource('var x = 1;\nexport default opencascade;\n')).toBe(
      'var x = 1;\nmodule.exports = opencascade;',
    );
  });

  it('refuses a loader it does not recognise', () => {
    expect(() => toCommonJsSource('var x = 1;\n')).toThrow(/does not end in the expected export/);
  });

  it('loads the kernel once and reuses it', async () => {
    if (!haveKernel) return;
    const a = await loadOcct(() => loadOcctNode(DIST));
    const b = await loadOcct(() => Promise.reject(new Error('must not be called')));
    expect(a).toBe(b);
  });
});

describe.skipIf(!haveKernel)('STEP file structure', () => {
  it('writes ISO-10303-21 with a named product', async () => {
    const k = await kernel();
    const model = build(k, rect(new SHAPE_POLY_SET(), 0, 0, 10, 10), 'named');
    const text = model.writeStep('/named.step');
    const lines = text.split('\n');

    expect(lines[0]).toBe('ISO-10303-21;');
    expect(lines).toContain('HEADER;');
    expect(lines).toContain('DATA;');
    expect(text).toMatch(/FILE_SCHEMA\(\('AUTOMOTIVE_DESIGN/);
    expect(text).toContain("PRODUCT('named_PCB'");
    expect(text).toContain('CLOSED_SHELL');
  });
});
