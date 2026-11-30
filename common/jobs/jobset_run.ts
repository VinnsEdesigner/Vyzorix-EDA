// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * Running a jobset: destinations → jobs → outputs.
 *
 * Upstream splits this three ways — `JOBSET` (the file), `JOB_DISPATCHER` (a
 * type → handler table, which calls `ClearExistingOutputs` and then the
 * handler) and the destination loop in the application. The file and the
 * handlers are ported; this is the loop, kept here so the engine and the app
 * run a jobset the same way instead of each writing their own.
 *
 * The loop's rules are upstream's:
 *
 * - a destination with no output path does not run (`OutputPrecheck`);
 * - a destination runs the jobs its `only` list names, in that order, or every
 *   job when the list is empty;
 * - each job's outputs are cleared before it runs, so a second run cannot
 *   inherit the first one's files;
 * - the handler, not the runner, decides what a path means.
 *
 * ### One deliberate difference
 *
 * Upstream aborts a destination on the first job that fails. Here a job that
 * cannot run is **reported and the rest still run**, because a batch that stops
 * at the first unported type leaves a user with nothing to look at; the
 * destination is still marked failed, so a caller that wants all-or-nothing has
 * it in one field.
 */
import type { JOB, JOB_OUTPUT } from './job.js';
import { JOB_REGISTRY, type JOB_DOCUMENT_KIND } from './job_registry.js';
import type { JOBSET, JOBSET_DESTINATION } from './jobset.js';
import { makeOutputHandler, type HandledFile, type OutputOptions } from './jobs_output.js';

/** What one job did. */
export interface JobResult {
  id: string;
  type: string;
  ok: boolean;
  messages: string[];
  outputs: readonly JOB_OUTPUT[];
}

/** What one destination did. */
export interface DestinationResult {
  id: string;
  type: JOBSET_DESTINATION['type'];
  description: string;
  ok: boolean;
  resolvedOutputPath: string | null;
  files: HandledFile[];
  errors: string[];
  jobs: JobResult[];
}

/** Runs one job: fills its outputs, or says why it could not. */
export type JobExecutor = (aJob: JOB) => { ok: boolean; messages?: readonly string[] };

export interface RunOptions extends OutputOptions {
  /** Type → executor. A type with none is reported, not skipped. */
  executors: ReadonlyMap<string, JobExecutor>;
  /** Build a job from its type and stored settings; defaults to the registry. */
  makeJob?: (aType: string, aSettings: Record<string, unknown>) => JOB | null;
  /**
   * The document this run is against. A job whose registry entry needs a
   * different one is reported by name rather than handed to an executor that
   * would read the wrong document (`JOB_REGISTRY::GetKifaceType`, the rule
   * `JOBS_RUNNER::RunJobsForDestination` applies before `ProcessJob`).
   */
  documentKind?: JOB_DOCUMENT_KIND;
  /**
   * Several documents, for a jobset that holds jobs for more than one. A job
   * runs when its own document is in this list; the executor is then chosen by
   * `executorsForType`. This is how a batch mixing board and schematic jobs
   * runs both, the way `JOBS_RUNNER` opens the right frame per job.
   */
  documentKinds?: readonly JOB_DOCUMENT_KIND[];
  /** Pick the executor for a job's registry type; overrides `executors`. */
  executorsForType?: (aRegistryType: string) => JobExecutor | undefined;
}

/** Run every destination in the set. */
export function runJobset(aJobset: JOBSET, aOptions: RunOptions): DestinationResult[] {
  const makeJob = aOptions.makeJob ?? defaultMakeJob;
  const results: DestinationResult[] = [];

  for (const destination of aJobset.destinations) {
    const handler = makeOutputHandler(destination.type);
    handler.FromJson({ output_path: destination.outputPath });

    const result: DestinationResult = {
      id: destination.id,
      type: destination.type,
      description: destination.GetDescription(),
      ok: false,
      resolvedOutputPath: null,
      files: [],
      errors: [],
      jobs: [],
    };
    results.push(result);

    if (!handler.OutputPrecheck()) {
      result.errors.push(`${destination.GetDescription()} has no output path`);
      continue;
    }

    const outputs: HandledFile[] = [];

    for (const setJob of aJobset.GetJobsForDestination(destination)) {
      const job = makeJob(setJob.type, setJob.settings);
      const jobResult: JobResult = {
        id: setJob.id,
        type: setJob.type,
        ok: false,
        messages: [],
        outputs: [],
      };
      result.jobs.push(jobResult);

      if (!job) {
        jobResult.messages.push(`no job of type "${setJob.type}" is ported yet`);
        continue;
      }

      const needed = JOB_REGISTRY.GetDocumentKind(setJob.type);

      if (JOB_REGISTRY.IsCliOnly(setJob.type)) {
        // A `kicad-cli` command: KiCad's jobset panel never lists it, so a real
        // `.kicad_jobset` cannot hold one. Run it by name instead.
        jobResult.messages.push(
          `"${setJob.type}" is a kicad-cli command, not a jobset job; run it with RunJob`,
        );
        continue;
      }

      if (aOptions.documentKind && needed && needed !== 'none' && needed !== aOptions.documentKind) {
        jobResult.messages.push(
          `this job needs a ${needed} document; this run is against a ${aOptions.documentKind}`,
        );
        continue;
      }

      job.FromJson(setJob.settings);
      job.ClearExistingOutputs();

      const executor = aOptions.executorsForType
        ? aOptions.executorsForType(setJob.type)
        : aOptions.executors.get(job.GetType());
      if (!executor) {
        jobResult.messages.push(`nothing can run a "${job.GetType()}" job yet`);
        continue;
      }

      const ran = executor(job);
      jobResult.ok = ran.ok;
      jobResult.messages.push(...(ran.messages ?? []));
      jobResult.outputs = job.GetOutputs();

      for (const output of job.GetOutputs()) {
        outputs.push({
          path: output.path,
          ...(output.bytes === undefined ? {} : { bytes: output.bytes }),
        });
      }
    }

    const handled = handler.HandleOutputs(outputs, aOptions);
    result.ok = handled.ok && result.jobs.every((job) => job.ok);
    result.resolvedOutputPath = handled.resolvedOutputPath;
    result.files = handled.files;
    result.errors.push(...handled.errors);
  }

  return results;
}

/** `JOB_REGISTRY::CreateInstance` plus the settings the file stored. */
function defaultMakeJob(aType: string, aSettings: Record<string, unknown>): JOB | null {
  const job = JOB_REGISTRY.CreateInstance(aType);
  if (!job) return null;
  job.FromJson(aSettings);
  return job;
}
