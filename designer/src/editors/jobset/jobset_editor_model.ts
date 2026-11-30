// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * The jobset editor's decisions, with no DOM in them.
 *
 * `panel_jobset.cpp` is a wx dialog: two lists (the jobs, the output
 * destinations) and a button per operation. The dialog here is a React
 * component; this file is the half that decides what an edit *means* — add a
 * job, remove one and prune the destinations that named it, toggle a job in a
 * destination's `only` list — so that half is testable without a browser.
 *
 * Every operation returns a **new** `JOBSET`; the caller keeps the old one
 * until it is replaced. The file's text is `serialiseJobset`'s, not rewritten
 * here.
 */
import { JOB_REGISTRY } from '@vyzorix/common/jobs/job_registry.js';
import {
  JOBSET,
  JOBSET_DESTINATION,
  JOBSET_JOB,
  serialiseJobset,
  type JOBSET_DESTINATION_T,
} from '@vyzorix/common/jobs/jobset.js';

/** The jobset types the panel may add: registered, not deprecated, not a command. */
export function jobsetJobTypes(): string[] {
  return JOB_REGISTRY.GetJobsetTypes();
}

/** What a job type is called in a list. */
export function jobTypeLabel(aType: string): string {
  return JOB_REGISTRY.GetTitle(aType) ?? aType;
}

/** A deep copy, so an edit cannot mutate the object the caller still holds. */
function deepClone<T>(aValue: T): T {
  return typeof globalThis.structuredClone === 'function'
    ? globalThis.structuredClone(aValue)
    : (JSON.parse(JSON.stringify(aValue)) as T);
}

/** A deep copy of a jobset. */
export function cloneJobset(aJobset: JOBSET): JOBSET {
  const copy = new JOBSET(aJobset.fullName);
  copy.jobs = aJobset.jobs.map(
    (job) => new JOBSET_JOB(job.id, job.type, deepClone(job.settings), job.rawDescription()),
  );
  copy.destinations = aJobset.destinations.map((d) => {
    const dest = new JOBSET_DESTINATION(d.id, d.type);
    dest.only = [...d.only];
    dest.outputPath = d.outputPath;
    dest.description = d.description;
    return dest;
  });
  return copy;
}

/** A `JOBSET_JOB` at the settings a fresh job of that type starts at. */
export function newJob(aType: string, aId: string): JOBSET_JOB {
  const job = JOB_REGISTRY.CreateInstance(aType);
  if (!job) throw new Error(`no job of type "${aType}" is ported`);
  return new JOBSET_JOB(aId, aType, job.ToJson(), '');
}

/** Add a job. */
export function addJob(aJobset: JOBSET, aType: string, aId: string): JOBSET {
  const next = cloneJobset(aJobset);
  next.jobs.push(newJob(aType, aId));
  return next;
}

/** Remove a job, and drop it from every destination that named it. */
export function removeJob(aJobset: JOBSET, aId: string): JOBSET {
  const next = cloneJobset(aJobset);
  next.jobs = next.jobs.filter((job) => job.id !== aId);
  for (const dest of next.destinations) dest.only = dest.only.filter((id) => id !== aId);
  return next;
}

/** Move a job up (-1) or down (+1) in the batch; a no-op at either end. */
export function moveJob(aJobset: JOBSET, aId: string, aDelta: number): JOBSET {
  const next = cloneJobset(aJobset);
  const from = next.jobs.findIndex((j) => j.id === aId);
  if (from === -1) return next;

  const to = from + 1;
  if (to < 0 || to >= next.jobs.length) return next;

  const [job] = next.jobs.splice(from, 1);
  next.jobs.splice(to, 0, job!);
  return next;
}

/** Replace a job's settings object. */
export function setJobSettings(
  aJobset: JOBSET,
  aId: string,
  aSettings: Record<string, unknown>,
): JOBSET {
  const next = cloneJobset(aJobset);
  const job = next.jobs.find((j) => j.id === aId);
  if (job) job.settings = deepClone(aSettings);
  return next;
}

/** The description a job type shows when the file stores none. */
export function jobDefaultDescription(aType: string): string {
  return JOB_REGISTRY.CreateInstance(aType)?.GetDefaultDescription() ?? '';
}

/**
 * Replace a job's stored description. A description equal to the job's default
 * is stored as empty, as `JOBSET_JOB::SetDescription` does, so the file does not
 * grow a copy of a string the job already knows.
 */
export function setJobDescription(aJobset: JOBSET, aId: string, aDescription: string): JOBSET {
  const next = cloneJobset(aJobset);
  const job = next.jobs.find((j) => j.id === aId);
  if (job) job.SetDescription(aDescription, jobDefaultDescription(job.type));
  return next;
}

/** Add an output destination. */
export function addDestination(
  aJobset: JOBSET,
  aType: JOBSET_DESTINATION_T,
  aId: string,
): JOBSET {
  const next = cloneJobset(aJobset);
  next.destinations.push(new JOBSET_DESTINATION(aId, aType));
  return next;
}

/** Remove an output destination. */
export function removeDestination(aJobset: JOBSET, aId: string): JOBSET {
  const next = cloneJobset(aJobset);
  next.destinations = next.destinations.filter((d) => d.id !== aId);
  return next;
}

/** Set a destination's stored description (`JOBSET_DESTINATION::SetDescription`). */
export function setDestinationDescription(aJobset: JOBSET, aId: string, aDescription: string): JOBSET {
  const next = cloneJobset(aJobset);
  const dest = next.destinations.find((d) => d.id === aId);
  if (dest) dest.SetDescription(aDescription);
  return next;
}

/** Replace a destination's `only` list (empty means every job). */
export function setDestinationOnly(aJobset: JOBSET, aId: string, aOnly: readonly string[]): JOBSET {
  const next = cloneJobset(aJobset);
  const dest = next.destinations.find((d) => d.id === aId);
  if (dest) dest.only = [...aOnly];
  return next;
}

/** Set a destination's output path. */
export function setDestinationPath(aJobset: JOBSET, aId: string, aPath: string): JOBSET {
  const next = cloneJobset(aJobset);
  const dest = next.destinations.find((d) => d.id === aId);
  if (dest) dest.outputPath = aPath;
  return next;
}

/**
 * Whether a destination runs a job. An empty `only` means every job, which is
 * `JOBSET::GetJobsForDestination`'s rule.
 */
export function destinationIncludesJob(aDest: JOBSET_DESTINATION, aJobId: string): boolean {
  return aDest.only.length === 0 || aDest.only.includes(aJobId);
}

/**
 * Toggle a job in a destination's `only` list.
 *
 * The empty list means "every job", so unchecking the last included job would
 * silently flip the destination to running *all* of them. It is refused: the
 * destination keeps at least one job. Unchecking from an empty list first
 * materialises the current "all" set, minus the job being unchecked.
 */
export function toggleDestinationJob(
  aJobset: JOBSET,
  aDestinationId: string,
  aJobId: string,
): JOBSET {
  const next = cloneJobset(aJobset);
  const dest = next.destinations.find((d) => d.id === aDestinationId);
  if (!dest) return next;

  const included = destinationIncludesJob(dest, aJobId);

  if (included) {
    const current = dest.only.length === 0 ? next.jobs.map((j) => j.id) : dest.only;
    const remaining = current.filter((id) => id !== aJobId);
    if (remaining.length === 0) return next; // never an empty set: empty means all
    dest.only = remaining;
  } else {
    dest.only = [...dest.only, aJobId];
  }

  return next;
}

/** The file's text, as a save would write it. */
export function jobsetText(aJobset: JOBSET): string {
  return serialiseJobset(aJobset);
}
