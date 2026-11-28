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
 * small. STEP export is not: it needs the OpenCASCADE kernel, which is a
 * different dependency and a much bigger job.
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
export function exportPosition(s: Session): OutputFile[] {
  const board = s.board;
  const files: OutputFile[] = [];

  const writer = new PLACEFILE_GERBER_WRITER(board);
  writer.SetOptions({ x: 0, y: 0 });
  writer.SetFileSink((name: string, bytes: Uint8Array) => files.push({ name, bytes }));

  // Front and back separately: assembly needs both, and each names its own file.
  writer.CreatePlaceFile('', PCB_LAYER_ID.F_Cu, false, true, false);
  if (board.GetCopperLayerCount() > 1) {
    writer.CreatePlaceFile('', PCB_LAYER_ID.B_Cu, false, true, false);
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

/** A file name without its directory or extension. */
function stemOf(aPath: string): string {
  return (aPath.split('/').pop() ?? aPath).replace(/\.[^.]+$/, '');
}
