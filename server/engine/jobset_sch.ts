// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * The schematic's jobset executors.
 *
 * `jobset_run.ts` is the board's executors, and it opens a board. A schematic
 * job (`sch_export_bom`, `sch_export_netlist`, `sch_export_plot_*`, `sch_erc`)
 * reads a schematic instead, so the runner picks this map when the session is a
 * schematic — the same choice `JOBS_RUNNER::RunJobsForDestination` makes from
 * `JOB_REGISTRY::GetKifaceType` (`jobs_runner.cpp:263-289`).
 *
 * Each executor is a thin mapping from the job's settings to the export call,
 * which is the ported class the editor already uses. Settings the engine cannot
 * apply are **named** in the job's messages, never swallowed: a jobset field
 * that appears to work and does nothing is the bug this file exists to avoid.
 */
import type { JOB } from '@vyzorix/common/jobs/job.js';
import type { JobExecutor } from '@vyzorix/common/jobs/jobset_run.js';
import { JOB_EXPORT_SCH_BOM } from '@vyzorix/common/jobs/job_export_sch_bom.js';
import { JOB_EXPORT_SCH_NETLIST } from '@vyzorix/common/jobs/job_export_sch_netlist.js';
import { JOB_EXPORT_SCH_PLOT } from '@vyzorix/common/jobs/job_export_sch_plot.js';
import { JOB_SCH_ERC } from '@vyzorix/common/jobs/job_sch_erc.js';
import { ERC_REPORT } from '@vyzorix/eeschema/erc/erc_report.js';
import { SHEETLIST_ERC_ITEMS_PROVIDER } from '@vyzorix/eeschema/erc/erc_settings.js';
import { schErcLines } from '@vyzorix/eeschema/sch_script_api.js';
import type { SchematicSession } from './schematic.js';
import {
  schematicBomJobOutput,
  schematicNetlistFormatOutput,
  schematicPlotOutput,
  type SchematicExportOutput,
} from './sch_exports.js';

/** A document's name without its directory or extension. */
function stemOf(aPath: string): string {
  return (aPath.split('/').pop() ?? aPath).replace(/\.[^.]+$/, '');
}

/**
 * The name a job's output takes: the job's own path when it set one, else the
 * exporter's name. A directory job's path is a prefix; a file job's is the name.
 */
function jobOutputName(aJob: JOB, aDefault: string, aIsDirectory: boolean): string {
  const configured = aJob.GetConfiguredOutputPath();
  if (configured === '') return aDefault;
  if (!aIsDirectory) return configured;
  return `${configured.replace(/\/+$/, '')}/${aDefault.replace(/^\/+/, '')}`;
}

/** The messages an export's notices become, and whether any of them is fatal. */
function noticesToMessages(
  aOutput: SchematicExportOutput,
  aMessages: string[],
): { fatal: boolean } {
  let fatal = false;

  for (const notice of aOutput.notices) {
    aMessages.push(notice.message);
    if (notice.severity === 'error') fatal = true;
  }

  return { fatal };
}

/**
 * `sch_export_plot_*`: the schematic as PDF, SVG, DXF or PostScript.
 *
 * The format comes from the job's `format` key, which a jobset may override on
 * any of the plot subclasses — upstream's base parameter wins over the
 * subclass's default, so this reads the job, not the registry name.
 */
function plotExecutor(aSession: SchematicSession): JobExecutor {
  return (aJob: JOB) => {
    if (!(aJob instanceof JOB_EXPORT_SCH_PLOT)) {
      return { ok: false, messages: [`"${aJob.GetType()}" is not the plot job this executor runs`] };
    }

    if (aJob.plotFormat === 'hpgl') {
      // `EESCHEMA_JOBS_HANDLER::JobExportPlot`: KiCad 10 dropped HPGL plotting.
      return {
        ok: false,
        messages: ['Plotting to HPGL is no longer supported as of KiCad 10.0.'],
      };
    }

    const messages: string[] = [];

    const variant = aJob.variant !== '' ? aJob.variant : (aJob.variantNames[0] ?? '');
    if (variant !== '' && variant !== 'all') aSession.schematic.SetCurrentVariant(variant);

    const out = schematicPlotOutput(aSession, aJob.plotFormat, {
      color: !aJob.blackAndWhite,
      drawingSheet: aJob.plotDrawingSheet,
      background: aJob.useBackgroundColor,
      hopOver: aJob.showHopOver,
      pageSize: aJob.pageSizeSelect,
      metadata: aJob.pdfMetadata,
      plotAll: aJob.plotAll,
    });

    if (aJob.theme !== '') messages.push(`color_theme "${aJob.theme}" is not applied yet`);
    if (aJob.minPenWidth !== 847) messages.push('min_pen_width is not applied yet');
    if (aJob.drawingSheet !== '') messages.push('a custom drawing_sheet is not applied yet');
    if (!aJob.pdfPropertyPopups) messages.push('pdf_property_popups is not applied yet');
    if (!aJob.pdfHierarchicalLinks) messages.push('pdf_hierarchical_links is not applied yet');

    const { fatal } = noticesToMessages(out, messages);
    const directory = aJob.plotFormat !== 'pdf';
    for (const file of out.files) aJob.AddOutput(jobOutputName(aJob, file.name, directory), file.bytes);

    return { ok: out.files.length > 0 && !fatal, messages };
  };
}

/**
 * `sch_export_netlist`: the netlist in the job's format.
 *
 * The variant is the first name when the job names any, which is upstream's
 * rule for this job (`eeschema_jobs_handler.cpp:424-433`).
 */
function netlistExecutor(aSession: SchematicSession): JobExecutor {
  return (aJob: JOB) => {
    if (!(aJob instanceof JOB_EXPORT_SCH_NETLIST)) {
      return {
        ok: false,
        messages: [`"${aJob.GetType()}" is not the netlist job this executor runs`],
      };
    }

    const messages: string[] = [];

    if (aJob.variantNames.length > 0) {
      const variant = aJob.variantNames[0]!;
      if (variant !== 'all') aSession.schematic.SetCurrentVariant(variant);
    }

    const out = schematicNetlistFormatOutput(aSession, aJob.format);

    if (aJob.spiceSaveAllVoltages || aJob.spiceSaveAllCurrents) {
      messages.push('the spice.save_all_* switches are not applied yet');
    }
    if (aJob.spiceSaveAllDissipations || aJob.spiceSaveAllEvents) {
      messages.push('the spice.save_all_* switches are not applied yet');
    }

    const { fatal } = noticesToMessages(out, messages);
    for (const file of out.files) aJob.AddOutput(jobOutputName(aJob, file.name, false), file.bytes);

    return { ok: out.files.length > 0 && !fatal, messages };
  };
}

/**
 * `sch_export_bom`: the bill of materials, with the job's columns and presets.
 *
 * A job naming more than one variant writes one file per variant only when its
 * output path carries `${VARIANT}`; otherwise it writes the selected variant,
 * which is upstream's rule (`eeschema_jobs_handler.cpp:836-880`).
 */
function bomExecutor(aSession: SchematicSession): JobExecutor {
  return (aJob: JOB) => {
    if (!(aJob instanceof JOB_EXPORT_SCH_BOM)) {
      return { ok: false, messages: [`"${aJob.GetType()}" is not the BOM job this executor runs`] };
    }

    const messages: string[] = [];
    const configured = aJob.GetConfiguredOutputPath();
    const hasVariantPlaceholder = configured.includes('${VARIANT}');

    const variants =
      aJob.variantNames.length > 1 && hasVariantPlaceholder
        ? aJob.variantNames
        : [aJob.GetSelectedVariant()];

    let fatal = false;
    let produced = 0;

    for (const variant of variants) {
      const out = schematicBomJobOutput(aSession, aJob, variant);
      const result = noticesToMessages(out, messages);
      fatal ||= result.fatal;

      for (const file of out.files) {
        produced++;
        const name = hasVariantPlaceholder
          ? configured.replace('${VARIANT}', variant)
          : jobOutputName(aJob, file.name, false);
        aJob.AddOutput(name, file.bytes);
      }
    }

    return { ok: produced > 0 && !fatal, messages };
  };
}

/**
 * `sch_erc`: run ERC and write the report, text or JSON.
 *
 * The markers `schErcLines` attaches are the same ones the editor's ERC dialog
 * reads, so the provider below sees exactly the violations ERC found. A run with
 * violations still writes its report; `fail_on_error` only decides whether the
 * job counts as a failure (`eeschema_jobs_handler.cpp:1389-1399`).
 */
function ercExecutor(aSession: SchematicSession): JobExecutor {
  return (aJob: JOB) => {
    if (!(aJob instanceof JOB_SCH_ERC)) {
      return { ok: false, messages: [`"${aJob.GetType()}" is not the ERC job this executor runs`] };
    }

    schErcLines(aSession.schematic, true);

    const provider = new SHEETLIST_ERC_ITEMS_PROVIDER(aSession.schematic);
    provider.SetSeverities(aJob.severity);

    const report = new ERC_REPORT(aSession.schematic, aJob.units, provider);
    const text = aJob.format === 'json' ? report.WriteJsonReport() : report.WriteTextReport();

    const extension = aJob.format === 'json' ? 'json' : 'rpt';
    const name = jobOutputName(aJob, `${stemOf(aSession.fileName)}-erc.${extension}`, false);
    aJob.AddOutput(name, new TextEncoder().encode(text));

    const violations = provider.GetCount();
    const messages = [`Found ${violations} violations`];

    // `fail_on_error`: violations fail the job, but the report is still written.
    const ok = !(aJob.failOnError && violations > 0);

    return { ok, messages };
  };
}

/** The schematic executors this build can supply, by job `GetType()`. */
export function schematicJobsetExecutors(aSession: SchematicSession): Map<string, JobExecutor> {
  return new Map<string, JobExecutor>([
    ['plot', plotExecutor(aSession)],
    ['netlist', netlistExecutor(aSession)],
    ['bom', bomExecutor(aSession)],
    ['erc', ercExecutor(aSession)],
  ]);
}
