// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * Board outputs: copper Gerbers, drill files, and the position file.
 *
 * ### Why not a filesystem
 *
 * A server has a working directory and this code must not care what is in it.
 * Both writers already take a **file sink** -- `(name, bytes) => void` -- and the
 * editor's own dialogs pass one to hand files to the browser. Here the sink
 * collects into an array, so nothing touches the disk and the caller gets bytes
 * it can write wherever it likes.
 *
 * That is also why this file needs no temporary directory, no cleanup, and
 * cannot clobber a user's file by accident.
 *
 * ### What is and is not here
 *
 * Copper Gerbers and drill files are the two a board needs to be made. The
 * position file (pick-and-place) is here because assembly needs it and it is
 * small, and VRML and STEP because a mechanical engineer needs the board as a
 * solid.
 *
 * STEP is the one output that cannot be generated synchronously from a pure
 * function: it drives the OpenCASCADE kernel, 63 MB of WASM, and takes seconds
 * on a real board. `exportStep` is therefore `async` and loads the kernel on
 * first use -- a session that only asks for Gerbers never pays for it.
 */

import { PCB_LAYER_ID } from '@vyzorix/common/layer_id.js';
import { LSET } from '@vyzorix/common/lset.js';
import { PCB_PLOT_PARAMS, DRILL_MARKS } from '@vyzorix/pcbnew/pcb_plot_params.js';
import { PLOT_FORMAT } from '@vyzorix/common/plotters/plotter.js';
import { PCB_PLOTTER } from '@vyzorix/pcbnew/pcb_plotter.js';
import { GERBER_WRITER } from '@vyzorix/pcbnew/exporters/gendrill_gerber_writer.js';
import { EXCELLON_WRITER } from '@vyzorix/pcbnew/exporters/gendrill_excellon_writer.js';
import { ZEROS_FMT } from '@vyzorix/pcbnew/exporters/gendrill_writer_base.js';
import { PLACEFILE_GERBER_WRITER } from '@vyzorix/pcbnew/exporters/gerber_placefile_writer.js';
import { EXPORTER_VRML } from '@vyzorix/pcbnew/exporters/exporter_vrml.js';
import {
  EXPORTER_STEP,
  defaultStepParams,
  type StepExportNotice,
} from '@vyzorix/pcbnew/exporters/step/exporter_step.js';
import { nodeKernel } from './occt_loader.js';
import { Reporter } from '@vyzorix/common/reporter.js';
import type { BOARD } from '@vyzorix/pcbnew/board.js';
import type { Session } from './sessions.js';

/** One produced file: a name the caller can use and the bytes. */
export interface OutputFile {
  name: string;
  bytes: Uint8Array;
}

/**
 * The layers a fabrication set needs: copper, silkscreen, mask, paste, outline.
 *
 * Not every board uses all of them, and the plotter skips a layer with nothing
 * on it -- so asking for all of them is right, and asking for a subset would
 * silently drop a user's paste layer the first time they had one.
 */
function fabricationLayers(aBoard: BOARD): PCB_LAYER_ID[] {
  const out: PCB_LAYER_ID[] = [];
  const copper = aBoard.GetCopperLayerCount();

  // Copper by name, which is how a board names them: F.Cu, In1.Cu, B.Cu.
  out.push(PCB_LAYER_ID.F_Cu);
  for (let i = 1; i < copper - 1; i++) {
    const name = `In${i}.Cu`;
    out.push(aBoard.GetLayerID(name));
  }
  if (copper > 1) out.push(PCB_LAYER_ID.B_Cu);

  out.push(
    PCB_LAYER_ID.F_SilkS,
    PCB_LAYER_ID.B_SilkS,
    PCB_LAYER_ID.F_Mask,
    PCB_LAYER_ID.B_Mask,
    PCB_LAYER_ID.F_Paste,
    PCB_LAYER_ID.B_Paste,
    PCB_LAYER_ID.F_Fab,
    PCB_LAYER_ID.B_Fab,
    PCB_LAYER_ID.Edge_Cuts,
  );

  return out.filter((l) => l !== PCB_LAYER_ID.UNDEFINED_LAYER);
}

/**
 * Copper and mask Gerbers, the set a fabricator asks for.
 *
 * `PCB_PLOTTER::Plot` takes a sink, so the files come back in memory. The plot
 * parameters start from the board's own -- so a user's own Gerber settings are
 * honoured rather than overridden by a server default.
 */
export function exportGerbers(s: Session): OutputFile[] {
  const board = s.board;
  const files: OutputFile[] = [];

  const params = new PCB_PLOT_PARAMS();
  params.assign(board.GetPlotOptions());
  params.SetFormat(PLOT_FORMAT.GERBER);
  params.SetPlotFrameRef(false);
  params.SetMirror(false);
  params.SetNegative(false);
  params.SetAutoScale(false);
  params.SetScale(1);
  params.SetDrillMarksType(DRILL_MARKS.NO_DRILL_SHAPE);
  params.SetUseGerberX2format(true);
  params.SetIncludeGerberNetlistInfo(true);

  const layers = fabricationLayers(board);
  params.SetLayerSelection(new LSET(layers));

  const plotter = new PCB_PLOTTER(board, new Reporter(), params);
  plotter.Plot(
    '',
    layers,
    [],
    false,
    (name: string, bytes: Uint8Array) => files.push({ name, bytes }),
    new Date(),
  );

  return files;
}

/**
 * One plot of the board in any of the plotter's formats: PDF, PostScript, DXF,
 * HPGL — the family the jobset's `pdf`/`ps`/`dxf`/`hpgl` jobs drive.
 *
 * The layers come from the job when it names any, otherwise the fabrication set;
 * everything else is the board's own plot options, as in `exportGerbers`.
 */
export function exportPlot(
  s: Session,
  aFormat: PLOT_FORMAT,
  aLayers?: readonly string[],
): OutputFile[] {
  const board = s.board;
  const files: OutputFile[] = [];

  let layers: PCB_LAYER_ID[] = fabricationLayers(board);
  if (aLayers && aLayers.length > 0) {
    const wanted = new Set(
      aLayers
        .map((name) => board.GetLayerID(name))
        .filter((id) => id !== PCB_LAYER_ID.UNDEFINED_LAYER),
    );
    layers = layers.filter((layer) => wanted.has(layer));
  }

  const params = new PCB_PLOT_PARAMS();
  params.assign(board.GetPlotOptions());
  params.SetFormat(aFormat);
  params.SetPlotFrameRef(false);
  params.SetMirror(false);
  params.SetNegative(false);
  params.SetAutoScale(false);
  params.SetScale(1);
  params.SetDrillMarksType(DRILL_MARKS.NO_DRILL_SHAPE);
  params.SetLayerSelection(new LSET(layers));

  const plotter = new PCB_PLOTTER(board, new Reporter(), params);
  plotter.Plot(
    '',
    layers,
    [],
    false,
    (name: string, bytes: Uint8Array) => files.push({ name, bytes }),
    new Date(),
  );

  return files;
}

/** Drill files, Excellon by default -- what every fabricator accepts. */
export function exportDrill(s: Session): OutputFile[] {
  const board = s.board;
  const files: OutputFile[] = [];

  const writer = new EXCELLON_WRITER(board);
  writer.SetFormat(true /* metric */, ZEROS_FMT.DECIMAL_FORMAT, 3, 3);
  writer.SetOptions(false, false, { x: 0, y: 0 }, false);
  writer.SetRouteModeForOvalHoles(true);
  // The map file format the drill dialog's second entry selects: Gerber.
  writer.SetMapFileFormat(PLOT_FORMAT.GERBER);
  writer.SetPageInfo(board.GetPageSettings());
  writer.SetFileSink((name: string, bytes: Uint8Array) => files.push({ name, bytes }));

  writer.CreateDrillandMapFilesSet('', true, true);

  return files;
}

/** Pick-and-place, in the format assembly houses expect by default. */

/** The name a plot's files take: the board's, without its extension. */
function baseName(aBoard: BOARD): string {
  return aBoard.GetFileName().replace(/\.kicad_pcb$/, '') || 'board';
}

/**
 * The board as one SVG: every plotted layer, each in its own colour.
 *
 * `kicad-cli pcb export svg` writes a file per layer because a plot is a
 * stencil. A *picture* of the board is what a person wants when they check
 * their work, so the per-layer documents are merged here into one, each body
 * wrapped in `<g data-layer="…">` and left in the layer's own colour
 * (`SetBlackAndWhite(false)` is what makes the plotter emit them). The groups
 * are what make it more than a picture: a viewer — or a test — can hide or
 * count a named layer without parsing coordinates.
 *
 * Vector, not raster: nothing headless can rasterise without a browser engine
 * to do it, and an SVG opens anywhere.
 */
export interface SvgOptions {
  /** Layer names to plot; empty means the picture's default set. */
  layers?: readonly string[];
  /** Hug the board instead of drawing it on a page. */
  fitPageToBoard?: boolean;
  /** `PCB_PLOT_PARAMS::SetSvgPrecision`. */
  precision?: number;
  /** `single` is one document; `multi` is one file per layer, as `kicad-cli` writes. */
  genMode?: 'single' | 'multi';
}

export function exportSvg(s: Session, aOptions: SvgOptions = {}): OutputFile[] {
  const board = s.board;

  // A picture, not a stencil: copper bottom-up (so the top layer is not painted
  // over by the plane under it), then the silks, then the outline on top. Mask,
  // paste and fab are stencils, not a picture, and each would cover the last.
  let layers: PCB_LAYER_ID[] = [];
  const copper = board.GetCopperLayerCount();
  if (copper > 1) layers.push(PCB_LAYER_ID.B_Cu);
  for (let i = copper - 2; i >= 1; i--) layers.push(board.GetLayerID(`In${i}.Cu`));
  layers.push(PCB_LAYER_ID.F_Cu, PCB_LAYER_ID.B_SilkS, PCB_LAYER_ID.F_SilkS);
  layers.push(PCB_LAYER_ID.Edge_Cuts);

  // A job's own layer list wins: a picture of the layers it asked for, in the
  // same bottom-up order so nothing is painted over.
  if (aOptions.layers && aOptions.layers.length > 0) {
    const wanted = new Set(
      aOptions.layers
        .map((name) => board.GetLayerID(name))
        .filter((id) => id !== PCB_LAYER_ID.UNDEFINED_LAYER),
    );
    layers = layers.filter((layer) => wanted.has(layer));
  }

  const parts: { layer: string; body: string; viewBox: string; width: string; height: string }[] =
    [];

  for (const layer of layers) {
    const params = new PCB_PLOT_PARAMS();
    params.assign(board.GetPlotOptions());
    params.SetFormat(PLOT_FORMAT.SVG);
    params.SetPlotFrameRef(false);
    params.SetMirror(false);
    params.SetNegative(false);
    params.SetAutoScale(false);
    params.SetScale(1);
    params.SetDrillMarksType(DRILL_MARKS.NO_DRILL_SHAPE);
    // The plotter reads its pen colours from this, so a picture has them.
    params.SetBlackAndWhite(false);
    // Hug the board instead of drawing a small board on an A4 page.
    params.SetSvgFitPageToBoard(true);
    if (aOptions.precision !== undefined) params.SetSvgPrecision(aOptions.precision);
    params.SetLayerSelection(new LSET([layer]));

    let file: OutputFile | null = null;
    const plotter = new PCB_PLOTTER(board, new Reporter(), params);
    plotter.Plot(
      '',
      [layer],
      [],
      false,
      (name: string, bytes: Uint8Array) => {
        file = { name, bytes };
      },
      new Date(),
    );

    if (!file) continue;
    const text = new TextDecoder().decode((file as OutputFile).bytes);
    const open = /<svg[^>]*width="([^"]*)"[^>]*height="([^"]*)"[^>]*viewBox="([^"]*)"/.exec(text);
    const bodyStart = text.indexOf('>', text.indexOf('<svg'));
    const bodyEnd = text.lastIndexOf('</svg>');
    if (!open || bodyStart < 0 || bodyEnd < 0) continue;

    // The plotter's body, whole: slicing from the first inner `<g>` would drop
    // an opening tag and leave its closer behind, which is not a document.
    let body = text.slice(bodyStart + 1, bodyEnd);

    // Then drop its page-sized background — one per layer would paint over the
    // layers before it. It is the first group, and it is the one whose content
    // is a single `<rect>` and nothing else.
    const firstGroup = body.indexOf('<g ');
    if (firstGroup >= 0) {
      let depth = 0;
      let end = -1;
      for (let i = firstGroup; i < body.length; i++) {
        if (body.startsWith('<g', i)) depth += 1;
        else if (body.startsWith('</g>', i)) {
          depth -= 1;
          if (depth === 0) {
            end = i + 4;
            break;
          }
        }
      }
      const group = end > 0 ? body.slice(firstGroup, end) : '';
      if (group && group.includes('<rect') && !group.includes('<path')) {
        body = body.slice(0, firstGroup) + body.slice(end);
      }
    }

    parts.push({
      layer: board.GetLayerName(layer),
      body,
      viewBox: open[3] as string,
      width: open[1] as string,
      height: open[2] as string,
    });
  }

  if (parts.length === 0) return [];

  // `gen_mode: multi` is what `kicad-cli pcb export svg` writes: one document per
  // layer. The parts are already per-layer, so this is a different assembly of
  // the same documents rather than a second plot.
  if (aOptions.genMode === 'multi') {
    return parts.map((part) => ({
      name: `${baseName(board)}-${part.layer.replace(/\./g, '_')}.svg`,
      bytes: new TextEncoder().encode(
        `<?xml version="1.0" encoding="UTF-8"?>\n` +
          `<svg xmlns="http://www.w3.org/2000/svg" version="1.1" width="${part.width}" ` +
          `height="${part.height}" viewBox="${part.viewBox}">\n` +
          `<g data-layer="${part.layer}">${part.body}</g>\n</svg>\n`,
      ),
    }));
  }

  const body = parts.map((p) => `<g data-layer="${p.layer}">${p.body}</g>`).join('\n');

  // Crop to what was drawn. The plot lays the board on the page, so the page's
  // own viewBox leaves a thumbnail in the corner of an A4 sheet; the coordinates
  // are already in the document's own space, so their extent is the crop.
  const extent = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  const note = (x: number, y: number): void => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    extent.minX = Math.min(extent.minX, x);
    extent.minY = Math.min(extent.minY, y);
    extent.maxX = Math.max(extent.maxX, x);
    extent.maxY = Math.max(extent.maxY, y);
  };
  for (const [, d] of body.matchAll(/\sd="([^"]*)"/g)) {
    const numbers = (d ?? '').match(/-?\d+(?:\.\d+)?/g) ?? [];
    for (let i = 0; i + 1 < numbers.length; i += 2) {
      note(Number(numbers[i]), Number(numbers[i + 1]));
    }
  }
  for (const [, x, y, w, h] of body.matchAll(
    /<rect x="(-?[\d.]+)" y="(-?[\d.]+)" width="(-?[\d.]+)" height="(-?[\d.]+)"/g,
  )) {
    note(Number(x), Number(y));
    note(Number(x) + Number(w), Number(y) + Number(h));
  }

  const haveExtent = Number.isFinite(extent.minX) && extent.maxX > extent.minX;
  const pad = haveExtent ? Math.max(0.5, (extent.maxX - extent.minX) * 0.02) : 0;
  const viewBox = haveExtent
    ? `${(extent.minX - pad).toFixed(2)} ${(extent.minY - pad).toFixed(2)} ` +
      `${(extent.maxX - extent.minX + 2 * pad).toFixed(2)} ${(extent.maxY - extent.minY + 2 * pad).toFixed(2)}`
    : (parts[0] as (typeof parts)[number]).viewBox;
  const [vbX = 0, vbY = 0, vbW = 100, vbH = 100] = viewBox.split(/\s+/).map(Number);

  // `fit_page_to_board` false keeps the page the plot was laid out on.
  const viewBoxUsed =
    aOptions.fitPageToBoard === false ? (parts[0] as (typeof parts)[number]).viewBox : viewBox;

  // 10 px per millimetre: big enough to read, small enough to sit in a page.
  const doc =
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<svg xmlns="http://www.w3.org/2000/svg" version="1.1" ` +
    `width="${Math.round(vbW * 10)}" height="${Math.round(vbH * 10)}" viewBox="${viewBoxUsed}">\n` +
    `<rect x="${vbX}" y="${vbY}" width="${vbW}" height="${vbH}" fill="#000000"/>\n` +
    `${body}\n</svg>\n`;

  return [
    {
      name: `${board.GetFileName().replace(/\.kicad_pcb$/, '') || 'board'}.svg`,
      bytes: new TextEncoder().encode(doc),
    },
  ];
}

export function exportPosition(s: Session): OutputFile[] {
  const board = s.board;
  const files: OutputFile[] = [];

  const writer = new PLACEFILE_GERBER_WRITER(board);
  writer.SetOptions({ x: 0, y: 0 });
  writer.SetFileSink((name: string, bytes: Uint8Array) => files.push({ name, bytes }));

  // The writer names the file it is given; an empty name is a file with no name,
  // which a caller cannot save. `<board>-<side>.pos` is what the dialog writes.
  const base = (board.GetFileName() || 'board.kicad_pcb').replace(/\.kicad_pcb$/, '');

  // Front and back separately: assembly needs both, and each names its own file.
  writer.CreatePlaceFile(`${base}-F.pos`, PCB_LAYER_ID.F_Cu, false, true, false);
  if (board.GetCopperLayerCount() > 1) {
    writer.CreatePlaceFile(`${base}-B.pos`, PCB_LAYER_ID.B_Cu, false, true, false);
  }

  return files;
}

/**
 * The board as VRML.
 *
 * VRML is the 3D output this codebase can actually write: `ExportVRML_File`
 * returns the model as a string, so nothing touches the disk and the caller gets
 * bytes.
 *
 * **STEP is not here, and is not a missing line of glue.** KiCad writes STEP
 * through OpenCASCADE's `STEPCAFControl_Writer`, and this port links
 * `occt-import-js`, which only *reads* STEP. There is no writer to call, so a
 * `export_step` option would be a promise the engine cannot keep.
 */
export function exportVrml(s: Session): OutputFile[] {
  const messages: string[] = [];

  const body = new EXPORTER_VRML(s.board).ExportVRML_File(
    messages,
    2.54, // mm to VRML units; 2.54 is the value KiCad's own dialog defaults to
    true, // include unspecified models
    false, // exclude DNP
    false, // 3D model files in a folder: unsupported by the writer itself
    true, // relative paths
    '',
    0,
    0,
  );

  if (!body) return [];

  // VRML is text; the sink type wants bytes, so encode as UTF-8.
  return [{ name: `${stemOf(s.fileName)}.wrl`, bytes: new TextEncoder().encode(body) }];
}

/**
 * The board as a STEP solid.
 *
 * This is the whole of KiCad's `kicad-cli pcb export step`, exposed the same
 * way: the fabrication defaults (`EXPORTER_STEP_PARAMS`) plus the options a
 * caller can actually vary. Anything not named here uses KiCad's default, so a
 * bare call and `kicad-cli pcb export step` agree.
 *
 * The kernel is loaded from the installed `opencascade.js`; a deployment
 * without it gets a clear failure rather than a wrong file.
 */
export interface StepOptions {
  /** Wildcards, comma separated. Empty matches every net. */
  netFilter?: string;
  /** Wildcards, comma separated. Empty matches every reference. */
  componentFilter?: string;
  /** Copper, silk and mask beyond the outer copper. */
  innerCopper?: boolean;
  silkscreen?: boolean;
  soldermask?: boolean;
  tracksVias?: boolean;
  pads?: boolean;
  zones?: boolean;
  /** Leave the substrate out and export only copper and artwork. */
  boardOnly?: boolean;
  /**
   * Fuse coplanar shapes into one solid per layer.
   *
   * Default **on** for the server, unlike KiCad's dialog. The writer emits a
   * full B-rep per solid, so a board of 3800 separate copper islands takes
   * minutes and produces a file no CAD tool wants to open; fused, the same board
   * is one solid per layer. Upstream's own reason for having the option is the
   * same one.
   */
  fuseShapes?: boolean;
  /** Isotropic scale for every solid, `[x, y, z]`. `1` leaves it alone. */
  origin?: { x: number; y: number };
  useGridOrigin?: boolean;
  useDrillOrigin?: boolean;
}

export interface StepExport {
  files: OutputFile[];
  notices: StepExportNotice[];
}

export async function exportStep(s: Session, opts: StepOptions = {}): Promise<StepExport> {
  const kernel = await nodeKernel();

  const reporter = new Reporter();

  const exporter = new EXPORTER_STEP(
    s.board,
    {
      ...defaultStepParams(),
      netFilter: opts.netFilter ?? '',
      componentFilter: opts.componentFilter ?? '',
      origin: opts.origin ?? { x: 0, y: 0 },
      useGridOrigin: opts.useGridOrigin ?? false,
      useDrillOrigin: opts.useDrillOrigin ?? false,
      // KiCad's own defaults for `pcb export step`: the board body and the
      // component bodies, and nothing on the copper layers. That is deliberate
      // upstream — modelling every pad, track and zone as a separate prism is
      // both enormous and unnecessary for a mechanical fit check, which is what
      // STEP is for. A caller who wants the copper asks for it.
      exportInnerCopper: opts.innerCopper ?? false,
      exportSilkscreen: opts.silkscreen ?? false,
      exportSoldermask: opts.soldermask ?? false,
      exportTracksVias: opts.tracksVias ?? false,
      exportPads: opts.pads ?? false,
      exportZones: opts.zones ?? false,
      boardOnly: opts.boardOnly ?? false,
      fuseShapes: opts.fuseShapes ?? true,
      kernel,
    },
    reporter,
  );

  const result = exporter.export();

  return {
    files: [
      {
        // `s.fileName` is the name the caller gave the session, which the
        // engine test sets and a bare session may not. The board's own file
        // name is the fallback, and a session with neither still gets a file
        // rather than one named `.step`.
        name: `${stemOf(s.fileName || s.board.GetFileName() || 'board')}.step`,
        bytes: new TextEncoder().encode(result.step),
      },
    ],
    notices: [
      ...result.notices,
      {
        severity: 'debug' as const,
        message:
          `STEP: ${result.stats.boardBody} body solid(s), ` +
          `copper ${JSON.stringify(result.stats.copper)}, ` +
          `artwork ${JSON.stringify(result.stats.artwork)}, ` +
          `${result.elapsedSeconds.toFixed(2)} s`,
      },
    ],
  };
}

/** A file name without its directory or extension. */
function stemOf(aPath: string): string {
  return (aPath.split('/').pop() ?? aPath).replace(/\.[^.]+$/, '');
}
