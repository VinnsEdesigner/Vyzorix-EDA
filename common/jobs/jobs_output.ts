// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * JOBS_OUTPUT_HANDLER (`common/jobs/jobs_output*.h/.cpp`): where a jobset run's
 * files end up.
 *
 * Two destinations exist upstream: a **folder**, which is the files themselves,
 * and an **archive**, which is one zip of them. The names, the JSON keys, the
 * defaults and the precheck are upstream's; what changes is what "writing"
 * means without a filesystem — a handler returns the files it would have
 * written, with their paths, and the caller puts them wherever it likes.
 *
 * ### The zip is injected
 *
 * `common/` has no zip writer, and upstream's archive handler is a thin wrapper
 * over wxWidgets'. Rather than add a compression dependency to the shared
 * package — or approximate one — the archive takes a `zip` function, the same
 * way the SVG plotter takes its font and its raster image. The engine passes
 * `fflate`; a test passes a stub and checks what it was handed.
 *
 * ### Two upstream behaviours worth naming
 *
 * - A destination path is normalised before use: backslashes become `/`, `~`
 *   is the home directory, and the archive handler appends `.zip` when the path
 *   has no extension of its own.
 * - `aPathsWithOverwriteDisallowed` is a real safety rule, not decoration: the
 *   project's own files must not be clobbered by a batch. Here that means a run
 *   that would emit one of those paths fails, and says which.
 */

/** One file a run produced: a path and, when it has one, its bytes. */
export interface HandledFile {
  path: string;
  bytes?: Uint8Array;
}

/** What a handler needs that the filesystem used to give it. */
export interface OutputOptions {
  /** `~` expansion. Absent leaves a `~` path alone, which then fails its precheck. */
  homeDir?: string;
  /** Paths the run must not write over — upstream: the project's own files. */
  pathsWithOverwriteDisallowed?: readonly string[];
  /** The archive writer. Required only by the archive handler. */
  zip?: (aFiles: readonly HandledFile[], aArchivePath: string) => Uint8Array;
}

/** What handling the outputs did. */
export interface HandledOutputs {
  ok: boolean;
  /** `aResolvedOutputPath`: where the files went, when the handler could resolve it. */
  resolvedOutputPath: string | null;
  files: HandledFile[];
  errors: string[];
}

/** `outputPath.Replace( "\\", "/" )`, then `~` and a trailing slash. */
export function normaliseOutputPath(aPath: string, aHomeDir?: string): string {
  let path = aPath.replace(/\\/g, '/');

  if (path.startsWith('~') && aHomeDir !== undefined) path = aHomeDir + path.slice(1);

  // A destination is a directory (folder) or a file (archive); either way a
  // doubled separator would produce a path nobody meant.
  return path.replace(/\/{2,}/g, '/');
}

/** `EnsureFileExtension`: append `.ext` unless the name already has one. */
export function ensureFileExtension(aPath: string, aExtension: string): string {
  const name = aPath.slice(aPath.lastIndexOf('/') + 1);
  return name.includes('.') ? aPath : `${aPath}.${aExtension}`;
}

/** Join a destination directory and a produced file's own relative path. */
export function joinOutputPath(aDirectory: string, aFile: string): string {
  const directory = aDirectory.replace(/\/+$/, '');
  const file = aFile.replace(/^\/+/, '');
  return directory === '' ? file : `${directory}/${file}`;
}

/** `JOBS_OUTPUT_HANDLER`. */
export abstract class JOBS_OUTPUT_HANDLER {
  protected outputPath = '';

  /** `JOBS_OUTPUT_HANDLER::OutputPrecheck`: a destination with no path cannot run. */
  abstract OutputPrecheck(): boolean;

  /** `HandleOutputs`, returning the files instead of writing them. */
  abstract HandleOutputs(
    aOutputs: readonly HandledFile[],
    aOptions?: OutputOptions,
  ): HandledOutputs;

  abstract FromJson(aJson: Record<string, unknown>): void;
  abstract ToJson(aJson: Record<string, unknown>): void;

  /** `GetDefaultDescription`, which a jobset uses when none is stored. */
  abstract GetDefaultDescription(): string;

  /** `SetOutputPath` / `GetOutputPath`. */
  SetOutputPath(aPath: string): void {
    this.outputPath = aPath;
  }

  GetOutputPath(): string {
    return this.outputPath;
  }
}

/**
 * Two outputs that want the same path.
 *
 * Upstream writes a job's files into a temporary directory, so a later job with
 * the same file name silently replaces an earlier one; an archive with two
 * entries of one name is not readable at all. Neither is worth reproducing when
 * the files are bytes in memory and the collision is knowable: a destination
 * refuses the run and names the path.
 */
function checkCollisions(aFiles: readonly HandledFile[]): string[] {
  const seen = new Set<string>();
  const errors: string[] = [];
  for (const file of aFiles) {
    const path = normaliseOutputPath(file.path);
    if (seen.has(path)) errors.push(`two outputs both want ${path}`);
    seen.add(path);
  }
  return errors;
}

/** Which of a run's files a destination refuses to write over. */
function checkOverwrites(
  aFiles: readonly HandledFile[],
  aDisallowed: readonly string[] | undefined,
): string[] {
  if (!aDisallowed || aDisallowed.length === 0) return [];
  const forbidden = new Set(aDisallowed.map((p) => normaliseOutputPath(p)));
  return aFiles
    .filter((f) => forbidden.has(normaliseOutputPath(f.path)))
    .map((f) => `refusing to overwrite ${f.path}`);
}

/** `JOBS_OUTPUT_FOLDER`: the files, under the destination path. */
export class JOBS_OUTPUT_FOLDER extends JOBS_OUTPUT_HANDLER {
  OutputPrecheck(): boolean {
    return this.outputPath !== '';
  }

  HandleOutputs(aOutputs: readonly HandledFile[], aOptions: OutputOptions = {}): HandledOutputs {
    const directory = normaliseOutputPath(this.outputPath, aOptions.homeDir);
    const files: HandledFile[] = aOutputs.map((output) => ({
      path: joinOutputPath(directory, output.path),
      ...(output.bytes === undefined ? {} : { bytes: output.bytes }),
    }));

    const errors = [
      ...checkCollisions(files),
      ...checkOverwrites(files, aOptions.pathsWithOverwriteDisallowed),
    ];
    if (errors.length > 0) return { ok: false, resolvedOutputPath: null, files: [], errors };

    return { ok: true, resolvedOutputPath: directory, files, errors: [] };
  }

  FromJson(aJson: Record<string, unknown>): void {
    this.outputPath = typeof aJson.output_path === 'string' ? aJson.output_path : '';
  }

  ToJson(aJson: Record<string, unknown>): void {
    aJson.output_path = this.outputPath;
  }

  GetDefaultDescription(): string {
    return 'Folder';
  }
}

/**
 * `JOBS_OUTPUT_ARCHIVE`: one zip of the run's files.
 *
 * `format` is written as `"zip"` and read as zip whatever it says — upstream
 * does the same, and only models the one format.
 */
export class JOBS_OUTPUT_ARCHIVE extends JOBS_OUTPUT_HANDLER {
  OutputPrecheck(): boolean {
    return this.outputPath !== '';
  }

  HandleOutputs(aOutputs: readonly HandledFile[], aOptions: OutputOptions = {}): HandledOutputs {
    const archivePath = ensureFileExtension(
      normaliseOutputPath(this.outputPath, aOptions.homeDir),
      'zip',
    );

    const errors = [
      ...checkCollisions(aOutputs),
      ...checkOverwrites([{ path: archivePath }], aOptions.pathsWithOverwriteDisallowed),
    ];
    if (errors.length > 0) return { ok: false, resolvedOutputPath: null, files: [], errors };

    if (!aOptions.zip) {
      return {
        ok: false,
        resolvedOutputPath: null,
        files: [],
        errors: ['no zip writer was supplied: an archive destination needs one'],
      };
    }

    let bytes: Uint8Array;
    try {
      bytes = aOptions.zip(aOutputs, archivePath);
    } catch (e) {
      return {
        ok: false,
        resolvedOutputPath: null,
        files: [],
        errors: [e instanceof Error ? e.message : String(e)],
      };
    }

    return {
      ok: true,
      resolvedOutputPath: archivePath,
      files: [{ path: archivePath, bytes }],
      errors: [],
    };
  }

  FromJson(aJson: Record<string, unknown>): void {
    this.outputPath = typeof aJson.output_path === 'string' ? aJson.output_path : '';
  }

  ToJson(aJson: Record<string, unknown>): void {
    aJson.output_path = this.outputPath;
    aJson.format = 'zip';
  }

  GetDefaultDescription(): string {
    return 'Archive';
  }
}

/** Build the handler a destination type names, as `JOBSET_DESTINATION::InitOutputHandler` does. */
export function makeOutputHandler(aType: 'folder' | 'archive'): JOBS_OUTPUT_HANDLER {
  return aType === 'archive' ? new JOBS_OUTPUT_ARCHIVE() : new JOBS_OUTPUT_FOLDER();
}
