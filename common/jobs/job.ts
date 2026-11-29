// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * JOB (`common/jobs/job.h/.cpp`): one unit of batch work, and its settings.
 *
 * A job is a name (`type`), a bag of settings that round-trip through the
 * jobset's `settings` object, and the files it produced. Upstream's settings
 * are a list of `JOB_PARAM`s — each one a JSON path and a pointer — so that
 * `ToJson`/`FromJson` are declarative and a new setting is one line; that shape
 * is kept, because the alternative (a hand-written serialiser per job type) is
 * how a file format drifts from its own reader.
 *
 * ### What a job produces here
 *
 * Upstream's `JOB_OUTPUT` is a *path*: the job writes into a temporary
 * directory and the destination handler copies or zips it afterwards. There is
 * no filesystem here — a browser has none, and the engine deliberately keeps
 * one out of its outputs — so an output carries the path it wants and the
 * bytes, and the handler decides what to do with both.
 */

/** `JOB_OUTPUT`: one file a job produced. */
export interface JOB_OUTPUT {
  /** The name the job asked for, relative to the run's output directory. */
  path: string;
  /** The file's bytes. Absent when a caller only wants the name. */
  bytes?: Uint8Array;
}

/**
 * `JOB_PARAM<T>`: a setting, addressed by its JSON path.
 *
 * The getter/setter pair stands in for upstream's pointer, so a job declares
 * its settings and nothing else has to know how to write them.
 */
export class JobParam<T> {
  constructor(
    readonly jsonPath: string,
    private readonly get: () => T,
    private readonly set: (value: T) => void,
    private readonly defaultValue: T,
  ) {}

  /** The value as the file would carry it. */
  value(): T {
    return this.get();
  }

  /** `JOB_PARAM::ToJson`: write the current value at its path. */
  ToJson(aJson: Record<string, unknown>): void {
    aJson[this.jsonPath] = this.get();
  }

  /**
   * `JOB_PARAM::FromJson`: read the value, keeping the default when the key is
   * absent — which is what `j.value( path, default )` does upstream, and why a
   * jobset written by an older KiCad still loads.
   */
  FromJson(aJson: Record<string, unknown>): void {
    const raw = aJson[this.jsonPath];
    this.set(raw === undefined ? this.defaultValue : (raw as T));
  }
}

/** `JOB`: the base every job type extends. */
export abstract class JOB {
  readonly type: string;

  /** `m_outputPath`, as the job's own settings carry it. */
  protected outputPath = '';

  /** `m_outputPathIsDirectory`: whether the job writes one file or many. */
  readonly outputPathIsDirectory: boolean;

  /** `m_outputs`: what the last run produced. */
  protected outputs: JOB_OUTPUT[] = [];

  /** `m_params`, in declaration order. */
  protected params: JobParam<unknown>[] = [];

  constructor(aType: string, aOutputPathIsDirectory = false) {
    this.type = aType;
    this.outputPathIsDirectory = aOutputPathIsDirectory;
  }

  /** `JOB::GetType`. */
  GetType(): string {
    return this.type;
  }

  /** `JOB::GetOutputs`. */
  GetOutputs(): readonly JOB_OUTPUT[] {
    return this.outputs;
  }

  /** `JOB::ClearExistingOutputs`, which the dispatcher calls before a run. */
  ClearExistingOutputs(): void {
    this.outputs = [];
  }

  /** What a run adds, one file at a time. */
  AddOutput(aPath: string, aBytes?: Uint8Array): void {
    this.outputs.push({ path: aPath, ...(aBytes === undefined ? {} : { bytes: aBytes }) });
  }

  /** `JOB::GetConfiguredOutputPath`. */
  GetConfiguredOutputPath(): string {
    return this.outputPath;
  }

  /** `JOB::SetConfiguredOutputPath`. */
  SetConfiguredOutputPath(aPath: string): void {
    this.outputPath = aPath;
  }

  /** `JOB::GetDefaultDescription`, which a jobset uses when none is stored. */
  abstract GetDefaultDescription(): string;

  /** `JOB::ToJson`: the settings object a jobset stores under `settings`. */
  ToJson(): Record<string, unknown> {
    const json: Record<string, unknown> = {};
    for (const param of this.params) param.ToJson(json);
    return json;
  }

  /**
   * `JOB::FromJson`: read the settings object.
   *
   * Keys the job does not know are ignored here and preserved by the jobset
   * reader, which keeps the object verbatim — so a newer file survives a round
   * trip through this build.
   */
  FromJson(aJson: Record<string, unknown>): void {
    for (const param of this.params) param.FromJson(aJson);
  }
}
