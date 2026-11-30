// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * Running a `.kicad_jobset`, in the engine: the board's executors, and the
 * choice of which document's executors a run uses.
 *
 * `common/jobs/jobset_run.ts` is the destination loop; this supplies the things
 * it deliberately does not own — the executors that actually produce files, the
 * zip writer, and the schematic's executors (`jobset_sch.ts`) — and adapts the
 * result to the wire.
 *
 * ### The document decides
 *
 * A jobset is not tied to a board. `JOB_REGISTRY` records which document each
 * type runs on (`KIWAY::FACE_PCB` / `FACE_SCH` upstream), and `runJobsetForSession`
 * picks the board's or the schematic's executors from the open session. A job
 * whose type needs the other document is reported by name.
 *
 * ### Settings are applied or named
 *
 * Every board executor applies the settings the engine can honour (`side`,
 * `layers`, `generate_map`, `fit_page_to_board`, …) and reports the ones it
 * cannot in the job's messages, rather than silently ignoring them — a settings
 * dialog that appears to work and does nothing is the bug this file exists to
 * avoid.
 */
import type { Session } from './sessions.js';
import { exportDrill, exportGerbers, exportPlot, exportPosition, exportSvg } from './exporters.js';
import { PLOT_FORMAT } from '@vyzorix/common/plotters/plotter.js';
import { JOB_EXPORT_PCB_3D } from '@vyzorix/common/jobs/job_export_pcb_3d.js';
import { JOB_EXPORT_PCB_DXF } from '@vyzorix/common/jobs/job_export_pcb_dxf.js';
import { JOB_EXPORT_PCB_GENCAD } from '@vyzorix/common/jobs/job_export_pcb_gencad.js';
import { JOB_EXPORT_PCB_HPGL } from '@vyzorix/common/jobs/job_export_pcb_hpgl.js';
import { JOB_EXPORT_PCB_IPC2581 } from '@vyzorix/common/jobs/job_export_pcb_ipc2581.js';
import { JOB_EXPORT_PCB_IPCD356 } from '@vyzorix/common/jobs/job_export_pcb_ipcd356.js';
import { JOB_EXPORT_PCB_ODB } from '@vyzorix/common/jobs/job_export_pcb_odb.js';
import { JOB_EXPORT_PCB_PDF } from '@vyzorix/common/jobs/job_export_pcb_pdf.js';
import { JOB_EXPORT_PCB_PS } from '@vyzorix/common/jobs/job_export_pcb_ps.js';
import { GENCAD_EXPORTER } from '@vyzorix/pcbnew/exporters/export_gencad_writer.js';
import { IPC356D_WRITER } from '@vyzorix/pcbnew/exporters/export_d356.js';
import { PCB_IO_IPC2581 } from '@vyzorix/pcbnew/pcb_io/ipc2581/pcb_io_ipc2581.js';
import { exportVrml } from './exporters.js';
import { JOB_EXPORT_PCB_STATS } from '@vyzorix/common/jobs/job_export_pcb_stats.js';
import { JOB_EXPORT_PCB_SVG } from '@vyzorix/common/jobs/job_export_pcb_svg.js';
import { UNITS_PROVIDER } from '@vyzorix/common/units_provider.js';
import { pcbIUScale } from '@vyzorix/common/eda_units.js';
import {
  ComputeBoardStatistics,
  FormatBoardStatisticsJson,
  FormatBoardStatisticsReport,
} from '@vyzorix/pcbnew/board_statistics_report.js';
import { JOB_EXPORT_PCB_DRILL } from '@vyzorix/common/jobs/job_export_pcb_drill.js';
import { JOB_EXPORT_PCB_GERBERS } from '@vyzorix/common/jobs/job_export_pcb_gerbers.js';
import { PCB_LAYER_ID } from '@vyzorix/common/layer_id.js';
import type { JOB, JOB_OUTPUT } from '@vyzorix/common/jobs/job.js';
import { JOB_EXPORT_PCB_POS } from '@vyzorix/common/jobs/job_export_pcb_pos.js';
import { parseJobset, type JOBSET } from '@vyzorix/common/jobs/jobset.js';
import { JOB_REGISTRY, type JOB_DOCUMENT_KIND } from '@vyzorix/common/jobs/job_registry.js';
import {
  runJobset,
  type DestinationResult,
  type JobExecutor,
} from '@vyzorix/common/jobs/jobset_run.js';
import { zipOutputs } from './zip.js';
import { schematicJobsetExecutors } from './jobset_sch.js';
import { commandExecutors } from './jobset_cmd.js';

/** What running a jobset did, in the terms the wire carries. */
export interface JobsetRun {
  destinations: {
    id: string;
    type: string;
    description: string;
    ok: boolean;
    resolvedOutputPath: string;
    errors: string[];
    jobs: { id: string; type: string; ok: boolean; messages: string[] }[];
    files: { name: string; bytes: Uint8Array }[];
  }[];
  /** `jobs[3].type` and what is wrong with it, when the file itself is malformed. */
  problems: { path: string; message: string }[];
}

/**
 * The `pos` executor: the board's place files, filtered by `side`.
 *
 * A job's outputs are cleared by the runner before this is called, so this adds
 * and never appends.
 */
function positionExecutor(s: Session): JobExecutor {
  return (aJob: JOB) => {
    if (!(aJob instanceof JOB_EXPORT_PCB_POS)) {
      return {
        ok: false,
        messages: [`"${aJob.GetType()}" is not the position job this executor runs`],
      };
    }

    const messages: string[] = [];
    const files = exportPosition(s);

    const wanted = aJob.side;
    const kept = files.filter((file) => {
      if (wanted === JOB_EXPORT_PCB_POS.SIDE.BOTH) return true;
      return wanted === JOB_EXPORT_PCB_POS.SIDE.FRONT
        ? file.name.endsWith('-F.pos')
        : file.name.endsWith('-B.pos');
    });

    // Settings this executor cannot apply are named, not swallowed.
    if (aJob.format !== JOB_EXPORT_PCB_POS.FORMAT.GERBER) {
      messages.push(
        `format ${aJob.format === JOB_EXPORT_PCB_POS.FORMAT.CSV ? 'csv' : 'ascii'}: this engine writes the Gerber place file only`,
      );
    }
    if (aJob.singleFile) messages.push('single_file: this engine writes one file per side');
    if (aJob.smdOnly || aJob.excludeFootprintsWithTh || aJob.excludeDNP || aJob.excludeBOM) {
      messages.push('the pad filters are not applied yet');
    }
    if (aJob.variant !== '') messages.push(`variant "${aJob.variant}" is not applied yet`);

    for (const file of kept) aJob.AddOutput(file.name, file.bytes);

    return { ok: kept.length > 0, messages };
  };
}

/**
 * The `gerbers` executor: the engine's Gerber set, filtered to the job's layers.
 *
 * `layers` is the one setting that decides what a Gerber job *is*, so it is
 * applied: the exporter plots the fabrication set, and the files whose layer is
 * not in the job's list are dropped. The job file (`.gbrjob`) follows
 * `create_gerber_job_file`, and the rest of the settings — mirror, black and
 * white, the values/ref-des switches — are reported as not applied, because the
 * engine's plotter takes those from the board's own plot options.
 */
function gerbersExecutor(s: Session): JobExecutor {
  return (aJob: JOB) => {
    if (!(aJob instanceof JOB_EXPORT_PCB_GERBERS)) {
      return {
        ok: false,
        messages: [`"${aJob.GetType()}" is not the Gerbers job this executor runs`],
      };
    }

    const messages: string[] = [];
    const files = exportGerbers(s);
    const wanted = wantedLayerSuffixes(s, aJob.plotLayerSequence);

    const kept = files.filter((file) => {
      if (file.name.endsWith('.gbrjob')) return aJob.createJobsFile;
      if (wanted.size === 0) return true;
      return [...wanted].some((suffix) => file.name.includes(`-${suffix}.gbr`));
    });

    if (!aJob.createJobsFile) messages.push('create_gerber_job_file: the .gbrjob is not written');
    if (aJob.mirror || aJob.blackAndWhite || aJob.negative) {
      messages.push('mirror/black_and_white/negative come from the board plot options here');
    }
    if (!aJob.plotFootprintValues || !aJob.plotRefDes) {
      messages.push('plot_footprint_values / plot_ref_des come from the board plot options here');
    }

    for (const file of kept) aJob.AddOutput(file.name, file.bytes);
    return { ok: kept.length > 0, messages };
  };
}

/** The file-name suffix each requested layer's Gerber gets: `F.Cu` → `F_Cu`. */
function wantedLayerSuffixes(s: Session, aLayers: readonly string[]): Set<string> {
  const suffixes = new Set<string>();
  for (const name of aLayers) {
    const id = s.board.GetLayerID(name);
    if (id === PCB_LAYER_ID.UNDEFINED_LAYER) continue;
    // The plotter names a file after the layer's user name: F.SilkS is
    // "F.Silkscreen", so the suffix is that with the dot turned into an
    // underscore.
    suffixes.add(s.board.GetLayerName(id).replace(/\./g, '_'));
  }
  return suffixes;
}

/**
 * The `drill` executor: the engine's Excellon drill files.
 *
 * `generate_map` is applied (the map files are dropped when it is off) and
 * `format` is checked: this engine writes Excellon, so a Gerber drill job is
 * reported rather than silently answered with the wrong format. `units` is
 * always metric here — the writer is set up that way — and is reported when the
 * job asks for inches.
 */
function drillExecutor(s: Session): JobExecutor {
  return (aJob: JOB) => {
    if (!(aJob instanceof JOB_EXPORT_PCB_DRILL)) {
      return {
        ok: false,
        messages: [`"${aJob.GetType()}" is not the drill job this executor runs`],
      };
    }

    const messages: string[] = [];
    const files = exportDrill(s);

    const kept = files.filter((file) => aJob.generateMap || !file.name.includes('drl_map'));

    if (aJob.format !== 'excellon') {
      messages.push(`format ${aJob.format}: this engine writes Excellon only`);
    }
    if (aJob.units !== 'mm') messages.push('units: this engine writes the drill files in mm');
    if (!aJob.generateMap) messages.push('generate_map: the drill maps are not written');
    if (aJob.generateReport) messages.push('generate_report is not applied yet');
    if (aJob.excellonCombinePTHNPTH) {
      messages.push('excellon.combine_pth_npth: this engine writes PTH and NPTH separately');
    }

    for (const file of kept) aJob.AddOutput(file.name, file.bytes);
    return { ok: kept.length > 0, messages };
  };
}

/**
 * The `svg` executor: the board as SVG, honouring the settings that shape it.
 *
 * `layers` selects what is plotted, `fit_page_to_board` decides whether the
 * document hugs the board or keeps its page, `precision` is the plotter's own,
 * and `gen_mode` picks one document or one file per layer (which is what
 * `kicad-cli pcb export svg` writes). The colour theme and the scale are the
 * plotter's defaults here and are reported as not applied.
 */
function svgExecutor(s: Session): JobExecutor {
  return (aJob: JOB) => {
    if (!(aJob instanceof JOB_EXPORT_PCB_SVG)) {
      return { ok: false, messages: [`"${aJob.GetType()}" is not the SVG job this executor runs`] };
    }

    const messages: string[] = [];
    const files = exportSvg(s, {
      layers: aJob.plotLayerSequence,
      fitPageToBoard: aJob.fitPageToBoard,
      precision: aJob.precision,
      genMode: aJob.genMode,
    });

    if (aJob.colorTheme !== '') messages.push('color_theme is not applied yet');
    if (aJob.scale !== 1) messages.push('scale is not applied yet');

    for (const file of files) aJob.AddOutput(file.name, file.bytes);
    return { ok: files.length > 0, messages };
  };
}

/**
 * The `stats` executor: the board statistics report, or the same data as JSON.
 *
 * `units` picks the provider the report formats in; the three switches are the
 * ones `ComputeBoardStatistics` takes, so they are applied rather than reported.
 */
function statsExecutor(s: Session): JobExecutor {
  return (aJob: JOB) => {
    if (!(aJob instanceof JOB_EXPORT_PCB_STATS)) {
      return {
        ok: false,
        messages: [`"${aJob.GetType()}" is not the statistics job this executor runs`],
      };
    }

    const data = ComputeBoardStatistics(s.board, {
      excludeFootprintsWithoutPads: aJob.excludeFootprintsWithoutPads,
      subtractHolesFromBoardArea: aJob.subtractHolesFromBoardArea,
      subtractHolesFromCopperAreas: aJob.subtractHolesFromCopperAreas,
    });

    const units = new UNITS_PROVIDER(pcbIUScale, aJob.units === 'in' ? 'in' : 'mm');
    const name = s.fileName.replace(/\.kicad_pcb$/, '') || 'board';
    const text =
      aJob.format === 'json'
        ? FormatBoardStatisticsJson(data, s.board, units, name, name)
        : FormatBoardStatisticsReport(data, s.board, units, name, name);

    aJob.AddOutput(
      aJob.GetConfiguredOutputPath() === ''
        ? `${name}_statistics.${aJob.format === 'json' ? 'json' : 'rpt'}`
        : aJob.GetConfiguredOutputPath(),
      new TextEncoder().encode(text),
    );
    return { ok: true, messages: [] };
  };
}

/** A plot job of any format: PDF, PostScript, DXF or HPGL. */
function plotExecutor(
  s: Session,
  aFormat: PLOT_FORMAT,
  aKind: new (...args: never[]) => JOB,
): JobExecutor {
  return (aJob: JOB) => {
    if (!(aJob instanceof aKind)) {
      return {
        ok: false,
        messages: [`"${aJob.GetType()}" is not the plot job this executor runs`],
      };
    }

    const plotJob = aJob as unknown as { plotLayerSequence: string[] };
    const files = exportPlot(s, aFormat, plotJob.plotLayerSequence);

    for (const file of files) aJob.AddOutput(file.name, file.bytes);
    if (files.length > 0) return { ok: true, messages: [] };

    // HPGL is the one format the plotter itself refuses: KiCad 10 dropped it, and
    // the port says so. Reporting that beats "no files".
    return {
      ok: false,
      messages:
        aFormat === PLOT_FORMAT.HPGL
          ? ['HPGL plotting is no longer supported as of KiCad 10.0']
          : ['the plot produced no files'],
    };
  };
}

/**
 * `gencad`: the GenCAD exporter, with the job's four switches.
 *
 * `GENCAD_EXPORTER::WriteFile` takes a sink, so the file comes back as text and
 * nothing touches a disk. The switches are its own setters — applied, not
 * reported.
 */
function gencadExecutor(s: Session): JobExecutor {
  return (aJob: JOB) => {
    if (!(aJob instanceof JOB_EXPORT_PCB_GENCAD)) {
      return {
        ok: false,
        messages: [`"${aJob.GetType()}" is not the GenCAD job this executor runs`],
      };
    }

    const exporter = new GENCAD_EXPORTER(s.board);
    exporter.FlipBottomPads(aJob.flipBottomPads);
    exporter.UsePinNamesUnique(aJob.useUniquePins);
    exporter.UseIndividualShapes(aJob.useIndividualShapes);
    exporter.StoreOriginCoordsInFile(aJob.storeOriginCoords);

    const messages: string[] = [];
    if (aJob.useDrillOrigin) messages.push('use_drill_origin is not applied yet');

    let text = '';
    exporter.WriteFile(`${baseNameOf(s)}.cad`, (_path, aText) => {
      text = aText;
      return true;
    });

    if (text === '') return { ok: false, messages: ['the GenCAD exporter produced nothing'] };

    aJob.AddOutput(`${baseNameOf(s)}.cad`, new TextEncoder().encode(text));
    return { ok: true, messages };
  };
}

/** `ipcd356`: the bare-board test netlist. */
function ipcd356Executor(s: Session): JobExecutor {
  return (aJob: JOB) => {
    if (!(aJob instanceof JOB_EXPORT_PCB_IPCD356)) {
      return {
        ok: false,
        messages: [`"${aJob.GetType()}" is not the IPC-D-356 job this executor runs`],
      };
    }

    const text = new IPC356D_WRITER(s.board).Write();
    aJob.AddOutput(`${baseNameOf(s)}.d356`, new TextEncoder().encode(text));
    return { ok: true, messages: [] };
  };
}

/** `ipc2581`: the IPC-2581 writer the port already has. */
function ipc2581Executor(s: Session): JobExecutor {
  return (aJob: JOB) => {
    if (!(aJob instanceof JOB_EXPORT_PCB_IPC2581)) {
      return {
        ok: false,
        messages: [`"${aJob.GetType()}" is not the IPC-2581 job this executor runs`],
      };
    }

    const text = new PCB_IO_IPC2581().FormatBoard(s.board);
    aJob.AddOutput(`${baseNameOf(s)}.xml`, new TextEncoder().encode(text));
    return {
      ok: true,
      messages: ['the BOM field map and the drawing sheet are not applied yet'],
    };
  };
}

/** `3d`: VRML, or STEP when the job asks for it. */
function model3dExecutor(s: Session): JobExecutor {
  return (aJob: JOB) => {
    if (!(aJob instanceof JOB_EXPORT_PCB_3D)) {
      return { ok: false, messages: [`"${aJob.GetType()}" is not the 3D job this executor runs`] };
    }

    if (aJob.format === 'step' || aJob.format === 'stpz') {
      return {
        ok: false,
        messages: ['STEP from a jobset is not wired yet: ask for `vrml`, or use export_board'],
      };
    }

    const files = exportVrml(s);
    for (const file of files) aJob.AddOutput(file.name, file.bytes);
    return {
      ok: files.length > 0,
      messages: ['the 3D options (board_only, export_tracks, …) are not applied yet'],
    };
  };
}

/** `odb`: the writer is ported but its only entry point is the dialog. */
function odbExecutor(_s: Session): JobExecutor {
  return (aJob: JOB) => {
    if (!(aJob instanceof JOB_EXPORT_PCB_ODB)) {
      return {
        ok: false,
        messages: [`"${aJob.GetType()}" is not the ODB++ job this executor runs`],
      };
    }
    return {
      ok: false,
      messages: [
        'the ODB++ writer is ported but only reachable from its dialog (dialog_export_odbpp), ' +
          'which needs a window; nothing runs it headless yet',
      ],
    };
  };
}

/** The board's name without its extension, which the non-plot outputs are named after. */
function baseNameOf(s: Session): string {
  return s.fileName.replace(/\.kicad_pcb$/, '') || 'board';
}

/** The executors this build can supply, by job type. */
export function jobsetExecutors(s: Session): Map<string, JobExecutor> {
  return new Map<string, JobExecutor>([
    ['pos', positionExecutor(s)],
    ['gerbers', gerbersExecutor(s)],
    ['drill', drillExecutor(s)],
    ['svg', svgExecutor(s)],
    ['stats', statsExecutor(s)],
    ['pdf', plotExecutor(s, PLOT_FORMAT.PDF, JOB_EXPORT_PCB_PDF)],
    ['ps', plotExecutor(s, PLOT_FORMAT.POST, JOB_EXPORT_PCB_PS)],
    ['dxf', plotExecutor(s, PLOT_FORMAT.DXF, JOB_EXPORT_PCB_DXF)],
    ['hpgl', plotExecutor(s, PLOT_FORMAT.HPGL, JOB_EXPORT_PCB_HPGL)],
    ['gencad', gencadExecutor(s)],
    ['ipcd356', ipcd356Executor(s)],
    ['ipc2581', ipc2581Executor(s)],
    ['odb', odbExecutor(s)],
    ['3d', model3dExecutor(s)],
  ]);
}

/**
 * Every executor that can run against this session: the document's own jobs and
 * the `kicad-cli` commands. A command that needs another document is refused by
 * the runner's document-kind check, not by a missing executor.
 */
export function executorsForSession(s: Session): Map<string, JobExecutor> {
  const merged = new Map<string, JobExecutor>(commandExecutors(s));

  const own = s.schematic
    ? schematicJobsetExecutors(s.schematic)
    : s.footprint || s.symbol
      ? new Map<string, JobExecutor>()
      : jobsetExecutors(s);

  for (const [type, executor] of own) merged.set(type, executor);
  return merged;
}

/**
 * Parse and run a jobset against `s`.
 *
 * `aOnly` selects destinations by id or description, as `FindDestination` does;
 * empty means all of them. A dry run parses and reports what would run without
 * producing a byte — the same walk, which is what makes it a useful check of a
 * jobset before a 40-second Gerber batch.
 *
 * The session decides which executors run: a board's, or a schematic's. A job
 * that needs the other document is reported by name, not handed to an executor
 * that would read the wrong one.
 */
export function runJobsetForSession(
  s: Session,
  aText: string,
  aOptions: { fileName?: string; only?: readonly string[]; dryRun?: boolean; zip?: boolean } = {},
): JobsetRun {
  const { jobset, problems } = parseJobset(aText, aOptions.fileName ?? 'jobset.kicad_jobset');

  const destinations = selectDestinations(jobset, aOptions.only ?? []);
  const selected: JOBSET = new (jobset.constructor as new (f: string) => JOBSET)(jobset.fullName);
  selected.jobs = jobset.jobs;
  selected.destinations = destinations;

  const documentKind = s.schematic ? 'schematic' : s.footprint ? 'footprint' : s.symbol ? 'symbol' : 'board';
  const live = executorsForSession(s);

  const executors = aOptions.dryRun
    ? new Map<string, JobExecutor>(
        [...live.keys()].map((type) => [type, () => ({ ok: true, messages: ['dry run: not run'] })]),
      )
    : live;

  const results = runJobset(selected, {
    executors,
    documentKind,
    ...(aOptions.zip === false ? {} : { zip: zipOutputs }),
  });

  return {
    destinations: results.map(toWireDestination),
    problems,
  };
}

/**
 * Run a jobset against several open documents — the mixed case.
 *
 * A destination may hold board jobs and schematic jobs (the pinned
 * `qa/data/pcbnew/issue24474/common.kicad_jobset` does). Upstream opens the
 * right frame per job (`JOB_REGISTRY::GetKifaceType`); here each job is handed
 * the executor map of the document it needs, and a job whose document was not
 * supplied is reported by name.
 */
export function runJobsetForSessions(
  aSessions: ReadonlyMap<JOB_DOCUMENT_KIND, Session>,
  aText: string,
  aOptions: { fileName?: string; only?: readonly string[]; dryRun?: boolean; zip?: boolean } = {},
): JobsetRun {
  const { jobset, problems } = parseJobset(aText, aOptions.fileName ?? 'jobset.kicad_jobset');

  const destinations = selectDestinations(jobset, aOptions.only ?? []);
  const selected: JOBSET = new (jobset.constructor as new (f: string) => JOBSET)(jobset.fullName);
  selected.jobs = jobset.jobs;
  selected.destinations = destinations;

  const executorsForType = (aType: string): JobExecutor | undefined => {
    const kind = JOB_REGISTRY.GetDocumentKind(aType);
    if (!kind || kind === 'none') return undefined;

    const session = aSessions.get(kind);
    if (!session) return undefined;

    const job = JOB_REGISTRY.CreateInstance(aType);
    if (!job) return undefined;

    const executor = executorsForSession(session).get(job.GetType());
    if (!executor) return undefined;

    return aOptions.dryRun ? () => ({ ok: true, messages: ['dry run: not run'] }) : executor;
  };

  const results = runJobset(selected, {
    executors: new Map(),
    executorsForType,
    documentKinds: [...aSessions.keys()],
    ...(aOptions.zip === false ? {} : { zip: zipOutputs }),
  });

  return {
    destinations: results.map(toWireDestination),
    problems,
  };
}

/** `JOBSET::FindDestination`'s rule, applied to a list: an unknown name selects nothing. */
function selectDestinations(aJobset: JOBSET, aOnly: readonly string[]) {
  if (aOnly.length === 0) return aJobset.destinations;

  const selected = [];
  for (const name of aOnly) {
    const found = aJobset.FindDestination(name);
    if (found) selected.push(found);
  }
  return selected;
}

function toWireDestination(aResult: DestinationResult): JobsetRun['destinations'][number] {
  return {
    id: aResult.id,
    type: aResult.type,
    description: aResult.description,
    ok: aResult.ok,
    resolvedOutputPath: aResult.resolvedOutputPath ?? '',
    errors: aResult.errors,
    jobs: aResult.jobs.map((job) => ({
      id: job.id,
      type: job.type,
      ok: job.ok,
      messages: job.messages,
    })),
    files: aResult.files.map((file) => ({
      name: file.path,
      bytes: file.bytes ?? new Uint8Array(0),
    })),
  };
}

/** The outputs of a run, flattened — what a caller that only wants the files asks for. */
export function jobsetOutputs(aRun: JobsetRun): { name: string; bytes: Uint8Array }[] {
  return aRun.destinations.flatMap((destination) => destination.files);
}

export type { JOB_OUTPUT };
