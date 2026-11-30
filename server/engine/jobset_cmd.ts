// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * The `kicad-cli` command jobs, run against an open document.
 *
 * These types have no `REGISTER_JOB` at tag 10.0.6, so a `.kicad_jobset` cannot
 * hold them (KiCad's jobset panel lists the registry). They are commands —
 * `kicad-cli fp export svg`, `fp upgrade`, `sym export svg`, `sym upgrade`,
 * `sch upgrade` — and the engine runs them by name through `RunJob`, the
 * counterpart of `JOB_DISPATCHER::RunJob` / `ProcessJob`.
 *
 * ### What runs
 *
 * - `fp_export_svg` plots the session's footprint, the way
 *   `PCBNEW_JOBS_HANDLER::doFpExportSvg` does: clone it into an empty board,
 *   reset it, and plot every layer into one SVG.
 * - `fp_upgrade` and `upgrade` (schematic) return the document rewritten in the
 *   current format — `FootprintSave` / the schematic writer.
 * - `sym_export_svg` plots one symbol or the whole library, one file per unit
 *   and body style, through `exportSymbolSvg` (the `doSymExportSvg` port);
 *   `sym_upgrade` returns `FormatLibrary`'s text.
 * - `pythonbom` writes the XML BOM with `GNL_OPT_BOM` to `<schematic>-bom.xml`.
 *   Despite the name, upstream's `JobExportPythonBom` never runs Python either.
 */
import type { JOB } from '@vyzorix/common/jobs/job.js';
import type { LIB_SYMBOL } from '@vyzorix/eeschema/lib_symbol.js';
import type { JobExecutor } from '@vyzorix/common/jobs/jobset_run.js';
import { JOB_FP_EXPORT_SVG } from '@vyzorix/common/jobs/job_fp_export_svg.js';
import { JOB_FP_UPGRADE } from '@vyzorix/common/jobs/job_fp_upgrade.js';
import { JOB_SYM_EXPORT_SVG } from '@vyzorix/common/jobs/job_sym_export_svg.js';
import { JOB_SYM_UPGRADE } from '@vyzorix/common/jobs/job_sym_upgrade.js';
import { JOB_SCH_UPGRADE } from '@vyzorix/common/jobs/job_sch_upgrade.js';
import { JOB_EXPORT_SCH_PYTHONBOM } from '@vyzorix/common/jobs/job_export_sch_pythonbom.js';
import { LSET } from '@vyzorix/common/lset.js';
import { PCB_LAYER_ID } from '@vyzorix/common/layer_id.js';
import { PLOT_FORMAT } from '@vyzorix/common/plotters/plotter.js';
import { Reporter } from '@vyzorix/common/reporter.js';
import { ANGLE_0 } from '@vyzorix/kimath/src/geometry/eda_angle.js';
import { BOARD } from '@vyzorix/pcbnew/board.js';
import { ADD_MODE } from '@vyzorix/pcbnew/board_item_container.js';
import { PCB_PLOT_PARAMS } from '@vyzorix/pcbnew/pcb_plot_params.js';
import { PCB_PLOTTER } from '@vyzorix/pcbnew/pcb_plotter.js';
import {
  FormatFootprintForLibrary,
  footprintSaveClone,
} from '@vyzorix/pcbnew/pcb_io/kicad_sexpr/pcb_io_kicad_sexpr.js';
import { SCH_IO_KICAD_SEXPR_LIB_CACHE } from '@vyzorix/eeschema/sch_io/kicad_sexpr/sch_io_kicad_sexpr_lib_cache.js';
import { exportSymbolSvg } from '@vyzorix/eeschema/exporters/symbol_svg.js';
import {
  GNL_T,
  NETLIST_EXPORTER_XML,
} from '@vyzorix/eeschema/netlist_exporters/netlist_exporter_xml.js';
import { requireFootprint, requireSymbol, type Session } from './sessions.js';
import { schematicText } from './schematic.js';

/** A document's name without its directory or extension. */
function stemOf(aPath: string): string {
  return (aPath.split('/').pop() ?? aPath).replace(/\.[^.]+$/, '');
}

/** The name a footprint is known by: its library item name, else the file stem. */
function footprintName(aSession: Session): string {
  const name = requireFootprint(aSession).GetFPID().GetLibItemName();
  return name !== '' ? name : stemOf(aSession.fileName);
}

/**
 * `fp_export_svg`: the footprint as one SVG, every plotted layer in it.
 *
 * The fake-board trick is upstream's (`doFpExportSvg`, `pcbnew_jobs_handler.cpp`):
 * a `FOOTPRINT` is plotted by a `BOARD` plotter, so the footprint is cloned into
 * an empty board, laid down at the origin and on the front, and its pads lose
 * their nets. The plot is then fit to the footprint's own bounding box.
 */
function footprintSvgExecutor(aSession: Session): JobExecutor {
  return (aJob: JOB) => {
    if (!(aJob instanceof JOB_FP_EXPORT_SVG)) {
      return { ok: false, messages: [`"${aJob.GetType()}" is not the footprint SVG job this executor runs`] };
    }

    const source = requireFootprint(aSession);
    const name = footprintName(aSession);

    if (aJob.footprint !== '' && aJob.footprint !== name) {
      return { ok: false, messages: [`the footprint "${aJob.footprint}" is not this document`] };
    }

    const board = new BOARD();
    const footprint = source.Clone();
    footprint.SetParent(board);
    footprint.SetOrientation(ANGLE_0);
    footprint.SetPosition({ x: 0, y: 0 });

    for (const pad of footprint.Pads()) {
      pad.SetLocalRatsnestVisible(false);
      pad.SetNetCode(0);
    }

    board.Add(footprint, ADD_MODE.INSERT, true);

    const params = new PCB_PLOT_PARAMS();
    params.assign(board.GetPlotOptions());
    params.SetFormat(PLOT_FORMAT.SVG);
    params.SetPlotFrameRef(false);
    params.SetSvgFitPageToBoard(true);
    params.SetMirror(false);
    params.SetSkipPlotNPTH_Pads(false);
    params.SetBlackAndWhite(aJob.blackAndWhite);
    if (aJob.sketchPadsOnFabLayers) params.SetPlotPadNumbers(true);

    const layers =
      aJob.plotLayerSequence.length > 0
        ? aJob.plotLayerSequence
            .map((layerName) => board.GetLayerID(layerName))
            .filter((id) => id !== PCB_LAYER_ID.UNDEFINED_LAYER)
        : LSET.AllLayersMask().SeqStackupForPlotting();

    const produced: { name: string; bytes: Uint8Array }[] = [];

    const plotter = new PCB_PLOTTER(board, new Reporter(), params);
    plotter.Plot(
      `${name}.svg`,
      layers,
      [],
      false,
      (aFullPath: string, aBytes: Uint8Array) => {
        produced.push({ name: aFullPath.split('/').pop() ?? `${name}.svg`, bytes: aBytes });
      },
      new Date(),
      { aOutputPathIsSingle: true },
    );

    if (produced.length === 0) {
      return { ok: false, messages: ['the footprint plotter produced no file'] };
    }

    for (const file of produced) aJob.AddOutput(file.name, file.bytes);

    const messages: string[] = [];
    if (aJob.colorTheme !== '') messages.push(`color_theme "${aJob.colorTheme}" is not applied yet`);

    return { ok: true, messages };
  };
}

/** `fp_upgrade`: the footprint rewritten in the current format. */
function footprintUpgradeExecutor(aSession: Session): JobExecutor {
  return (aJob: JOB) => {
    if (!(aJob instanceof JOB_FP_UPGRADE)) {
      return { ok: false, messages: [`"${aJob.GetType()}" is not the footprint upgrade this executor runs`] };
    }

    const clone = requireFootprint(aSession).Clone();
    footprintSaveClone(clone);

    aJob.AddOutput(
      `${stemOf(aSession.fileName)}.kicad_mod`,
      new TextEncoder().encode(FormatFootprintForLibrary(clone)),
    );

    const messages: string[] = [];
    if (aJob.outputLibraryPath !== '') {
      messages.push('output_library_path is not used: the upgraded footprint is returned as a file');
    }

    return { ok: true, messages };
  };
}

/** `upgrade` (schematic): the schematic rewritten in the current format. */
function schematicUpgradeExecutor(aSession: Session): JobExecutor {
  return (aJob: JOB) => {
    if (!(aJob instanceof JOB_SCH_UPGRADE)) {
      return { ok: false, messages: [`"${aJob.GetType()}" is not the schematic upgrade this executor runs`] };
    }

    if (!aSession.schematic) {
      return { ok: false, messages: ['this job needs a schematic document'] };
    }

    aJob.AddOutput(
      `${stemOf(aSession.fileName)}.kicad_sch`,
      new TextEncoder().encode(schematicText(aSession.schematic)),
    );

    return { ok: true, messages: [] };
  };
}

/** The name a job's output takes: the job's own path when it set one, else the default. */
function outputName(aJob: JOB, aDefault: string, aIsDirectory: boolean): string {
  const configured = aJob.GetConfiguredOutputPath();
  if (configured === '') return aDefault;
  if (!aIsDirectory) return configured;
  return `${configured.replace(/\/+$/, '')}/${aDefault.replace(/^\/+/, '')}`;
}

/** `sym_export_svg`: one SVG per unit and body style, for one symbol or the whole library. */
function symbolSvgExecutor(aSession: Session): JobExecutor {
  return (aJob: JOB) => {
    if (!(aJob instanceof JOB_SYM_EXPORT_SVG)) {
      return {
        ok: false,
        messages: [`"${aJob.GetType()}" is not the symbol SVG job this executor runs`],
      };
    }

    const library = requireSymbol(aSession);
    const messages: string[] = [];

    let selected: LIB_SYMBOL[];
    if (aJob.symbol !== '') {
      const one = library.symbols.get(aJob.symbol);
      if (!one) {
        return { ok: false, messages: [`there is no symbol "${aJob.symbol}" in this library`] };
      }
      selected = [one];
    } else {
      selected = [...library.symbols.values()];
    }

    let produced = 0;
    for (const symbol of selected) {
      const files = exportSymbolSvg(symbol, {
        color: !aJob.blackAndWhite,
        includeHiddenPins: aJob.includeHiddenPins,
        includeHiddenFields: aJob.includeHiddenFields,
      });

      for (const file of files) {
        produced++;
        aJob.AddOutput(outputName(aJob, file.name, true), file.bytes);
      }
    }

    if (aJob.colorTheme !== '') messages.push(`color_theme "${aJob.colorTheme}" is not applied yet`);
    return { ok: produced > 0, messages };
  };
}

/** `sym_upgrade`: the library rewritten in the current format (`SaveLibrary`'s text). */
function symbolUpgradeExecutor(aSession: Session): JobExecutor {
  return (aJob: JOB) => {
    if (!(aJob instanceof JOB_SYM_UPGRADE)) {
      return {
        ok: false,
        messages: [`"${aJob.GetType()}" is not the symbol upgrade this executor runs`],
      };
    }

    const library = requireSymbol(aSession);
    const text = SCH_IO_KICAD_SEXPR_LIB_CACHE.FormatLibrary([...library.symbols.values()]);

    aJob.AddOutput(`${stemOf(aSession.fileName)}.kicad_sym`, new TextEncoder().encode(text));

    const messages: string[] = [];
    if (aJob.outputLibraryPath !== '') {
      messages.push('output_library_path is not used: the upgraded library is returned as a file');
    }
    return { ok: true, messages };
  };
}

/**
 * `pythonbom`: the XML BOM a project's Python script reads.
 *
 * Despite the name, `JobExportPythonBom` does not run Python at all: it writes
 * the netlist XML with `GNL_OPT_BOM` to `<schematic>-bom.xml`
 * (`eeschema_jobs_handler.cpp:895-963`). That is exactly what this does.
 */
function pythonBomExecutor(aSession: Session): JobExecutor {
  return (aJob: JOB) => {
    if (!(aJob instanceof JOB_EXPORT_SCH_PYTHONBOM)) {
      return {
        ok: false,
        messages: [`"${aJob.GetType()}" is not the Python BOM job this executor runs`],
      };
    }

    if (!aSession.schematic) {
      return { ok: false, messages: ['this job needs a schematic document'] };
    }

    const text = new NETLIST_EXPORTER_XML(aSession.schematic.schematic).WriteNetlistText(
      GNL_T.GNL_OPT_BOM,
    );

    aJob.AddOutput(
      outputName(aJob, `${stemOf(aSession.fileName)}-bom.xml`, false),
      new TextEncoder().encode(text),
    );

    return { ok: true, messages: [] };
  };
}

/** The command executors this build can supply, by job `GetType()`. */
export function commandExecutors(aSession: Session): Map<string, JobExecutor> {
  return new Map<string, JobExecutor>([
    ['fpsvg', footprintSvgExecutor(aSession)],
    ['fpupgrade', footprintUpgradeExecutor(aSession)],
    ['upgrade', schematicUpgradeExecutor(aSession)],
    ['symsvg', symbolSvgExecutor(aSession)],
    ['symupgrade', symbolUpgradeExecutor(aSession)],
    ['pythonbom', pythonBomExecutor(aSession)],
  ]);
}
