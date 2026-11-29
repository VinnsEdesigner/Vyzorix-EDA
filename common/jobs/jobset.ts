// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * JOBSET (`common/jobs/jobset.h/.cpp`): a `.kicad_jobset` file — the batch of
 * fabrication jobs a project runs, and where each run's output goes.
 *
 * This is the file itself: its schema, its defaults, and the two lookups the
 * runner needs (`GetJobsForDestination`, `FindDestination`). The runner that
 * executes the jobs comes next; this piece makes the file readable, writable and
 * round-trippable first, because every job type's settings are somebody else's
 * port and a format that loses the ones it does not understand is worse than no
 * format at all.
 *
 * ### Settings it does not model are kept
 *
 * A job's `settings` object is per-type data (`JOB_EXPORT_PCB_POS`'s format and
 * filter, a Gerber job's plot options), and most of those classes are not ported
 * yet. So the object is carried verbatim: parsed as JSON, written back
 * unchanged. Dropping unknown keys would silently rewrite a user's file, which
 * is the one thing a settings reader must never do.
 *
 * ### Where the numbers come from
 *
 * `jobsFileSchemaVersion = 1` and the two list keys (`jobs`, `outputs`) are
 * `JOBSET`'s constructor; the per-item keys are `to_json`/`from_json` beside it;
 * the destination type names are `JobsetDestinationTypeInfos`, and the default
 * descriptions are `JOBS_OUTPUT_FOLDER::GetDefaultDescription` ("Folder") and
 * `JOBS_OUTPUT_ARCHIVE`'s ("Archive").
 */

/** `const int jobsFileSchemaVersion = 1`. */
export const JOBS_FILE_SCHEMA_VERSION = 1;

/** `JOBSET_DESTINATION_T`, serialised as `folder` / `archive`. */
export type JOBSET_DESTINATION_T = 'folder' | 'archive';

/**
 * `JobsetDestinationTypeInfos`: the name each destination type carries when a
 * description is not set, and whether its output path is a folder.
 */
export const JOBSET_DESTINATION_TYPE_INFOS: Readonly<
  Record<JOBSET_DESTINATION_T, { name: string; outputPathIsFolder: boolean }>
> = {
  folder: { name: 'Folder', outputPathIsFolder: true },
  archive: { name: 'Archive', outputPathIsFolder: false },
};

/** A job's settings object, kept as it was read. */
export type JobSettings = Record<string, unknown>;

/** `JOBSET_JOB`: one job in the batch. */
export class JOBSET_JOB {
  id: string;
  type: string;
  settings: JobSettings;
  /** Stored only when it differs from the job's own default. */
  private description = '';

  constructor(aId: string, aType: string, aSettings: JobSettings = {}, aDescription = '') {
    this.id = aId;
    this.type = aType;
    this.settings = aSettings;
    this.description = aDescription;
  }

  /**
   * `JOBSET_JOB::GetDescription`: the stored description, or the job's default.
   *
   * The default is the job class's (`JOB::GetDefaultDescription`), which is not
   * ported per type yet, so an empty stored description stays empty here rather
   * than inventing a name — a caller that wants the default asks the job type.
   */
  GetDescription(aDefault: string): string {
    return this.description === '' ? aDefault : this.description;
  }

  /** `JOBSET_JOB::SetDescription`: the default is stored as empty, not copied. */
  SetDescription(aDescription: string, aDefault: string): void {
    this.description = aDescription === aDefault ? '' : aDescription;
  }

  /** The raw field, which is what the file carries. */
  rawDescription(): string {
    return this.description;
  }

  /** `JOBSET_JOB::operator==` compares the type only. */
  equals(aOther: JOBSET_JOB): boolean {
    return this.type === aOther.type;
  }
}

/** `JOBSET_DESTINATION`: where one run of the batch writes. */
export class JOBSET_DESTINATION {
  id: string;
  type: JOBSET_DESTINATION_T;
  /** Job ids this destination runs; empty means every job in the set. */
  only: string[];
  outputPath = '';
  description = '';

  constructor(aId = '', aType: JOBSET_DESTINATION_T = 'folder') {
    this.id = aId;
    this.type = aType;
    this.only = [];
  }

  /** `JOBS_OUTPUT_HANDLER::GetDefaultDescription`, by destination type. */
  GetDefaultDescription(): string {
    return JOBSET_DESTINATION_TYPE_INFOS[this.type].name;
  }

  /** `JOBSET_DESTINATION::GetDescription`. */
  GetDescription(): string {
    return this.description === '' ? this.GetDefaultDescription() : this.description;
  }

  SetDescription(aDescription: string): void {
    this.description = aDescription === this.GetDefaultDescription() ? '' : aDescription;
  }

  /**
   * The stored field, which is what `FindDestination` compares: upstream tests
   * `destination.m_description`, so a destination matched by its *default* name
   * is not found that way.
   */
  rawDescription(): string {
    return this.description;
  }

  /** `JOBSET_DESTINATION::GetPathInfo`. */
  GetPathInfo(): string {
    return this.outputPath;
  }

  /** `JOBSET_DESTINATION::OutputPrecheck`: a destination with no path cannot run. */
  OutputPrecheck(): boolean {
    return this.outputPath !== '';
  }

  /** `JOBSET_DESTINATION::operator==` compares the type only. */
  equals(aOther: JOBSET_DESTINATION): boolean {
    return this.type === aOther.type;
  }
}

/** What went wrong reading a file, without throwing on a caller's data. */
export interface JobsetParseProblem {
  /** The JSON path that is wrong, e.g. `jobs[1].type`. */
  path: string;
  message: string;
}

/** `JOBSET`: the file. */
export class JOBSET {
  jobs: JOBSET_JOB[] = [];
  destinations: JOBSET_DESTINATION[] = [];

  /** The file name without its path, as `GetFullName` answers. */
  readonly fullName: string;

  constructor(aFilename: string) {
    this.fullName = aFilename;
  }

  /** `JOBSET::GetJobsForDestination`: an empty `only` means the whole set. */
  GetJobsForDestination(aDestination: JOBSET_DESTINATION): JOBSET_JOB[] {
    if (aDestination.only.length === 0) return [...this.jobs];

    const result: JOBSET_JOB[] = [];
    for (const onlyId of aDestination.only) {
      const found = this.jobs.find((job) => job.id === onlyId);
      if (found) result.push(found);
    }
    return result;
  }

  /**
   * `JOBSET::FindDestination`: by id or description, and **null when more than
   * one matches** — upstream refuses the ambiguity rather than picking one,
   * because a batch that writes to the wrong folder is worse than one that
   * stops.
   */
  FindDestination(aDestinationStr: string): JOBSET_DESTINATION | null {
    const matches = this.destinations.filter(
      (d) => d.id === aDestinationStr || d.rawDescription() === aDestinationStr,
    );
    return matches.length === 1 ? (matches[0] as JOBSET_DESTINATION) : null;
  }

  /** `JOBSET::AddNewJob`. */
  AddNewJob(aId: string, aType: string, aSettings: JobSettings = {}): JOBSET_JOB {
    const job = new JOBSET_JOB(aId, aType, aSettings);
    this.jobs.push(job);
    return job;
  }

  /** `JOBSET::AddNewDestination`. */
  AddNewDestination(aId: string, aType: JOBSET_DESTINATION_T): JOBSET_DESTINATION {
    const destination = new JOBSET_DESTINATION(aId, aType);
    this.destinations.push(destination);
    return destination;
  }

  /** `JOBSET::RemoveJob`. */
  RemoveJob(aIndex: number): void {
    this.jobs.splice(aIndex, 1);
  }

  /** `JOBSET::RemoveDestination`. */
  RemoveDestination(aDestination: JOBSET_DESTINATION): void {
    this.destinations = this.destinations.filter((d) => d.id !== aDestination.id);
  }

  /** `JOBSET::MoveJobUp`. */
  MoveJobUp(aIndex: number): void {
    if (aIndex > 0) {
      const a = this.jobs[aIndex] as JOBSET_JOB;
      this.jobs[aIndex] = this.jobs[aIndex - 1] as JOBSET_JOB;
      this.jobs[aIndex - 1] = a;
    }
  }

  /** `JOBSET::MoveJobDown`. */
  MoveJobDown(aIndex: number): void {
    if (aIndex < this.jobs.length - 1) {
      const a = this.jobs[aIndex] as JOBSET_JOB;
      this.jobs[aIndex] = this.jobs[aIndex + 1] as JOBSET_JOB;
      this.jobs[aIndex + 1] = a;
    }
  }
}

/**
 * `from_json( j, JOBSET_JOB )`: `id`, `type`, `description`, `settings`.
 *
 * `type` and `id` are required — upstream calls `j.at()` on them and throws —
 * but a reader that throws on one bad job loses the twelve good ones after it,
 * so a malformed job is reported and skipped instead. The caller decides whether
 * to refuse the file.
 */
function jobFromJson(
  aJson: unknown,
  aPath: string,
  aProblems: JobsetParseProblem[],
): JOBSET_JOB | null {
  if (!aJson || typeof aJson !== 'object' || Array.isArray(aJson)) {
    aProblems.push({ path: aPath, message: 'a job must be an object' });
    return null;
  }

  const raw = aJson as Record<string, unknown>;
  const type = raw.type;
  const id = raw.id;

  if (typeof type !== 'string' || type === '') {
    aProblems.push({ path: `${aPath}.type`, message: 'a job needs a type' });
    return null;
  }
  if (typeof id !== 'string' || id === '') {
    aProblems.push({ path: `${aPath}.id`, message: 'a job needs an id' });
    return null;
  }

  const settings =
    raw.settings && typeof raw.settings === 'object' && !Array.isArray(raw.settings)
      ? (raw.settings as JobSettings)
      : {};

  if (raw.settings !== undefined && settings !== raw.settings) {
    aProblems.push({ path: `${aPath}.settings`, message: 'settings must be an object' });
  }

  return new JOBSET_JOB(
    id,
    type,
    settings,
    typeof raw.description === 'string' ? raw.description : '',
  );
}

/** `from_json( j, JOBSET_DESTINATION )`: `id`, `type`, `only`, `description`, `output_path`. */
function destinationFromJson(
  aJson: unknown,
  aPath: string,
  aProblems: JobsetParseProblem[],
): JOBSET_DESTINATION | null {
  if (!aJson || typeof aJson !== 'object' || Array.isArray(aJson)) {
    aProblems.push({ path: aPath, message: 'a destination must be an object' });
    return null;
  }

  const raw = aJson as Record<string, unknown>;
  const type = raw.type;

  if (type !== 'folder' && type !== 'archive') {
    aProblems.push({
      path: `${aPath}.type`,
      message: `a destination is "folder" or "archive", not ${JSON.stringify(type)}`,
    });
    return null;
  }

  const destination = new JOBSET_DESTINATION(typeof raw.id === 'string' ? raw.id : '', type);

  if (Array.isArray(raw.only)) {
    destination.only = raw.only.filter((v): v is string => typeof v === 'string');
  }

  destination.description = typeof raw.description === 'string' ? raw.description : '';
  destination.outputPath = typeof raw.output_path === 'string' ? raw.output_path : '';

  return destination;
}

/**
 * Read a `.kicad_jobset`.
 *
 * Returns the file and whatever was wrong with it. A file with problems is
 * still worth handing back — the jobs that parsed are the ones a caller can run
 * — but nothing is dropped silently.
 */
export function parseJobset(
  aText: string,
  aFilename = 'jobset.kicad_jobset',
): { jobset: JOBSET; problems: JobsetParseProblem[] } {
  const jobset = new JOBSET(aFilename);
  const problems: JobsetParseProblem[] = [];

  let root: unknown;
  try {
    root = JSON.parse(aText) as unknown;
  } catch (e) {
    problems.push({ path: '$', message: e instanceof Error ? e.message : String(e) });
    return { jobset, problems };
  }

  if (!root || typeof root !== 'object' || Array.isArray(root)) {
    problems.push({ path: '$', message: 'a jobset is a JSON object' });
    return { jobset, problems };
  }

  const raw = root as Record<string, unknown>;

  const version = (raw.meta as { version?: unknown } | undefined)?.version;
  if (version !== undefined && version !== JOBS_FILE_SCHEMA_VERSION) {
    problems.push({
      path: 'meta.version',
      message: `schema version ${JSON.stringify(version)} is not ${JOBS_FILE_SCHEMA_VERSION}`,
    });
  }

  const jobs = raw.jobs;
  if (jobs !== undefined && !Array.isArray(jobs)) {
    problems.push({ path: 'jobs', message: 'jobs must be a list' });
  } else {
    for (const [i, entry] of (jobs ?? []).entries()) {
      const job = jobFromJson(entry, `jobs[${i}]`, problems);
      if (job) jobset.jobs.push(job);
    }
  }

  const outputs = raw.outputs;
  if (outputs !== undefined && !Array.isArray(outputs)) {
    problems.push({ path: 'outputs', message: 'outputs must be a list' });
  } else {
    for (const [i, entry] of (outputs ?? []).entries()) {
      const destination = destinationFromJson(entry, `outputs[${i}]`, problems);
      if (destination) jobset.destinations.push(destination);
    }
  }

  return { jobset, problems };
}

/** `to_json`: the file as KiCad writes it, `meta` first. */
export function jobsetToJson(aJobset: JOBSET): Record<string, unknown> {
  return {
    meta: { filename: aJobset.fullName, version: JOBS_FILE_SCHEMA_VERSION },
    jobs: aJobset.jobs.map((job) => ({
      id: job.id,
      type: job.type,
      description: job.rawDescription(),
      settings: job.settings,
    })),
    outputs: aJobset.destinations.map((destination) => ({
      id: destination.id,
      type: destination.type,
      only: [...destination.only],
      description: destination.description,
      output_path: destination.outputPath,
    })),
  };
}

/** Serialise the way `JSON_SETTINGS::SaveToFile` does: two-space indent, newline. */
export function serialiseJobset(aJobset: JOBSET): string {
  return `${JSON.stringify(jobsetToJson(aJobset), null, 2)}\n`;
}
