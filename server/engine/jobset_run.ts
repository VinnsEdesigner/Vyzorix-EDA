// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * Running a `.kicad_jobset` against a board, in the engine.
 *
 * `common/jobs/jobset_run.ts` is the destination loop; this supplies the two
 * things it deliberately does not own — the executors that actually produce
 * files, and the zip writer — and adapts the result to the wire.
 *
 * ### What can run today
 *
 * One job type: **position** (`pos`), through the engine's place-file writer.
 * Every other type in a real jobset (`gerbers`, `drill`, …) is reported by name
 * with "no job of type … is ported yet", and the rest of the batch still runs —
 * a fabrication jobset typically holds both, and producing the position file
 * while saying plainly that the Gerbers did not run beats producing nothing.
 *
 * The position executor honours the settings it can: `side`. The ones it cannot
 * — the three formats (this engine writes the Gerber place file), the pad
 * filters, the origin and the variant — are reported in the job's messages
 * rather than silently ignored, because a settings dialog that appears to work
 * and does nothing is the bug this whole file exists to avoid.
 */
import type { Session } from './sessions.js';
import { exportPosition } from './exporters.js';
import type { JOB, JOB_OUTPUT } from '@vyzorix/common/jobs/job.js';
import { JOB_EXPORT_PCB_POS } from '@vyzorix/common/jobs/job_export_pcb_pos.js';
import { parseJobset, type JOBSET } from '@vyzorix/common/jobs/jobset.js';
import {
  runJobset,
  type DestinationResult,
  type JobExecutor,
} from '@vyzorix/common/jobs/jobset_run.js';
import { zipOutputs } from './zip.js';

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

/** The executors this build can supply, by job type. */
export function jobsetExecutors(s: Session): Map<string, JobExecutor> {
  return new Map<string, JobExecutor>([['pos', positionExecutor(s)]]);
}

/**
 * Parse and run a jobset against `s`.
 *
 * `aOnly` selects destinations by id or description, as `FindDestination` does;
 * empty means all of them. A dry run parses and reports what would run without
 * producing a byte — the same walk, which is what makes it a useful check of a
 * jobset before a 40-second Gerber batch.
 */
export function runJobsetForBoard(
  s: Session,
  aText: string,
  aOptions: { fileName?: string; only?: readonly string[]; dryRun?: boolean; zip?: boolean } = {},
): JobsetRun {
  const { jobset, problems } = parseJobset(aText, aOptions.fileName ?? 'jobset.kicad_jobset');

  const destinations = selectDestinations(jobset, aOptions.only ?? []);
  const selected: JOBSET = new (jobset.constructor as new (f: string) => JOBSET)(jobset.fullName);
  selected.jobs = jobset.jobs;
  selected.destinations = destinations;

  const executors = aOptions.dryRun
    ? new Map<string, JobExecutor>(
        [...jobsetExecutors(s).keys()].map((type) => [
          type,
          () => ({ ok: true, messages: ['dry run: not run'] }),
        ]),
      )
    : jobsetExecutors(s);

  const results = runJobset(selected, {
    executors,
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
