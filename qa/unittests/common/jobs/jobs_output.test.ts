// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * The two destination handlers, and the loop that runs a jobset through them.
 *
 * Pinned against `common/jobs/jobs_output_folder.cpp`,
 * `jobs_output_archive.cpp` and `job_dispatcher.cpp` at tag 10.0.6. The parts
 * that are not obvious, and are therefore tested:
 *
 * - a destination with no output path does not run;
 * - the folder handler keeps the job's own relative names and puts them under
 *   the destination, and refuses to write over a path it was told to protect;
 * - the archive handler appends `.zip` when the path has no extension, and
 *   needs a zip writer — it does not invent one;
 * - a job's outputs are cleared before it runs, so a second run does not
 *   inherit the first one's files;
 * - a job type nobody has ported is **named**, and the rest of the batch still
 *   runs.
 */
import { describe, expect, it } from 'vitest';
import { JOB } from '@vyzorix/common/jobs/job.js';
import {
  JOBS_OUTPUT_ARCHIVE,
  JOBS_OUTPUT_FOLDER,
  ensureFileExtension,
  joinOutputPath,
  makeOutputHandler,
  normaliseOutputPath,
} from '@vyzorix/common/jobs/jobs_output.js';
import { JOBSET } from '@vyzorix/common/jobs/jobset.js';
import { runJobset, type JobExecutor } from '@vyzorix/common/jobs/jobset_run.js';

/** A job that emits one file per name it was given, and counts its runs. */
class FakeJob extends JOB {
  files: string[] = [];
  runs = 0;

  constructor() {
    super('fake');
  }

  override GetDefaultDescription(): string {
    return 'Fake job';
  }

  run(): void {
    this.runs += 1;
    for (const name of this.files) this.AddOutput(name, new Uint8Array([1, 2, 3]));
  }
}

const executorFor =
  (job: FakeJob): JobExecutor =>
  () => {
    job.run();
    return { ok: true };
  };

describe('the folder destination', () => {
  it('puts each file under the destination path, keeping its own name', () => {
    const handler = new JOBS_OUTPUT_FOLDER();
    handler.SetOutputPath('/tmp/fab');

    const handled = handler.HandleOutputs([
      { path: 'board-F_Cu.gbr', bytes: new Uint8Array([1]) },
      { path: 'board-PTH.drl' },
    ]);

    expect(handled.ok).toBe(true);
    expect(handled.resolvedOutputPath).toBe('/tmp/fab');
    expect(handled.files.map((f) => f.path)).toEqual([
      '/tmp/fab/board-F_Cu.gbr',
      '/tmp/fab/board-PTH.drl',
    ]);
    expect(handled.files[0]?.bytes).toEqual(new Uint8Array([1]));
  });

  it('does not run with no output path', () => {
    expect(new JOBS_OUTPUT_FOLDER().OutputPrecheck()).toBe(false);
    const handler = new JOBS_OUTPUT_FOLDER();
    handler.SetOutputPath('/tmp/fab');
    expect(handler.OutputPrecheck()).toBe(true);
  });

  it('normalises a Windows path and expands ~, as the handler does', () => {
    expect(normaliseOutputPath('C:\\Users\\me\\fab')).toBe('C:/Users/me/fab');
    expect(normaliseOutputPath('~/fab', '/home/me')).toBe('/home/me/fab');
    // Without a home directory to expand into, the path is left alone.
    expect(normaliseOutputPath('~/fab')).toBe('~/fab');
    expect(joinOutputPath('/tmp/fab/', '/board.gbr')).toBe('/tmp/fab/board.gbr');
  });

  it('refuses a run whose files collide, naming the path', () => {
    const handler = new JOBS_OUTPUT_FOLDER();
    handler.SetOutputPath('/tmp/fab');

    const handled = handler.HandleOutputs([{ path: 'board.gbr' }, { path: 'board.gbr' }]);

    expect(handled.ok).toBe(false);
    expect(handled.files).toEqual([]);
    expect(handled.errors).toEqual(['two outputs both want /tmp/fab/board.gbr']);
  });

  it('refuses to write over a path it was told to protect', () => {
    const handler = new JOBS_OUTPUT_FOLDER();
    handler.SetOutputPath('/tmp/fab');

    const handled = handler.HandleOutputs([{ path: 'board.kicad_pcb' }], {
      pathsWithOverwriteDisallowed: ['/tmp/fab/board.kicad_pcb'],
    });

    expect(handled.ok).toBe(false);
    expect(handled.files).toEqual([]);
    expect(handled.errors).toEqual(['refusing to overwrite /tmp/fab/board.kicad_pcb']);
  });

  it('reads and writes the keys KiCad stores', () => {
    const handler = new JOBS_OUTPUT_FOLDER();
    handler.FromJson({ output_path: '/tmp/out', something_else: 1 });
    expect(handler.GetOutputPath()).toBe('/tmp/out');

    const json: Record<string, unknown> = {};
    handler.ToJson(json);
    expect(json).toEqual({ output_path: '/tmp/out' });
    expect(handler.GetDefaultDescription()).toBe('Folder');
  });
});

describe('the archive destination', () => {
  it('appends .zip when the path has no extension, and keeps one that has', () => {
    expect(ensureFileExtension('/tmp/fab', 'zip')).toBe('/tmp/fab.zip');
    expect(ensureFileExtension('/tmp/fab.zip', 'zip')).toBe('/tmp/fab.zip');
    expect(ensureFileExtension('/tmp/my.out', 'zip')).toBe('/tmp/my.out');
  });

  it('hands the files and the archive path to the zip writer it was given', () => {
    const handler = new JOBS_OUTPUT_ARCHIVE();
    handler.SetOutputPath('/tmp/fab');

    const seen: { files: string[]; path: string } = { files: [], path: '' };
    const handled = handler.HandleOutputs([{ path: 'a.gbr' }, { path: 'b.drl' }], {
      zip: (files, path) => {
        seen.files = files.map((f) => f.path);
        seen.path = path;
        return new Uint8Array([7]);
      },
    });

    expect(handled.ok).toBe(true);
    expect(seen).toEqual({ files: ['a.gbr', 'b.drl'], path: '/tmp/fab.zip' });
    expect(handled.files).toEqual([{ path: '/tmp/fab.zip', bytes: new Uint8Array([7]) }]);
  });

  it('says so rather than pretending, when no zip writer was supplied', () => {
    const handler = new JOBS_OUTPUT_ARCHIVE();
    handler.SetOutputPath('/tmp/fab');
    const handled = handler.HandleOutputs([{ path: 'a.gbr' }]);

    expect(handled.ok).toBe(false);
    expect(handled.errors[0]).toContain('no zip writer');
  });

  it('writes format "zip", which it also reads as zip whatever it says', () => {
    const handler = new JOBS_OUTPUT_ARCHIVE();
    handler.FromJson({ output_path: '/tmp/a.zip', format: 'tar' });
    const json: Record<string, unknown> = {};
    handler.ToJson(json);
    expect(json).toEqual({ output_path: '/tmp/a.zip', format: 'zip' });
    expect(handler.GetDefaultDescription()).toBe('Archive');
  });

  it('is what a destination type of "archive" builds', () => {
    expect(makeOutputHandler('archive')).toBeInstanceOf(JOBS_OUTPUT_ARCHIVE);
    expect(makeOutputHandler('folder')).toBeInstanceOf(JOBS_OUTPUT_FOLDER);
  });
});

describe('running a jobset', () => {
  const jobset = (): JOBSET => {
    const set = new JOBSET('run.kicad_jobset');
    set.AddNewJob('job-a', 'fake', { name: 'a' });
    set.AddNewJob('job-b', 'fake', { name: 'b' });
    return set;
  };

  it('runs every job into the destination, in file order, when "only" is empty', () => {
    const set = jobset();
    const destination = set.AddNewDestination('d', 'folder');
    destination.outputPath = '/tmp/out';

    const jobs = new Map<string, FakeJob>();
    const results = runJobset(set, {
      executors: new Map([
        [
          'fake',
          (job) => {
            (job as FakeJob).run();
            return { ok: true };
          },
        ],
      ]),
      makeJob: (type, settings) => {
        const job = new FakeJob();
        job.files = [`${settings.name}.gbr`];
        jobs.set(type, job);
        return job;
      },
    });

    expect(results).toHaveLength(1);
    expect(results[0]?.jobs.map((j) => j.id)).toEqual(['job-a', 'job-b']);
    // Two jobs, two files: a job's own name is kept under the destination.
    expect(results[0]?.files.map((f) => f.path)).toEqual(['/tmp/out/a.gbr', '/tmp/out/b.gbr']);
    expect(results[0]?.ok).toBe(true);
  });

  it('runs the jobs its "only" list names, in that order', () => {
    const set = jobset();
    const destination = set.AddNewDestination('d', 'folder');
    destination.outputPath = '/tmp/out';
    destination.only = ['job-b'];

    const results = runJobset(set, {
      executors: new Map([
        [
          'fake',
          (job) => {
            (job as FakeJob).run();
            return { ok: true };
          },
        ],
      ]),
      makeJob: () => {
        const job = new FakeJob();
        job.files = ['x.gbr'];
        return job;
      },
    });

    expect(results[0]?.jobs.map((j) => j.id)).toEqual(['job-b']);
  });

  it('does not run a destination with no output path', () => {
    const set = jobset();
    set.AddNewDestination('d', 'folder');

    const results = runJobset(set, {
      executors: new Map([
        [
          'fake',
          (job) => {
            (job as FakeJob).run();
            return { ok: true };
          },
        ],
      ]),
    });

    expect(results[0]?.ok).toBe(false);
    expect(results[0]?.errors).toEqual(['Folder has no output path']);
    expect(results[0]?.jobs).toEqual([]);
  });

  it('names a job type nobody has ported, and still runs the rest', () => {
    const set = new JOBSET('r.kicad_jobset');
    set.AddNewJob('a', 'not-a-job');
    set.AddNewJob('b', 'fake');
    const destination = set.AddNewDestination('d', 'folder');
    destination.outputPath = '/tmp/out';

    const results = runJobset(set, {
      executors: new Map([
        [
          'fake',
          (job) => {
            (job as FakeJob).run();
            return { ok: true };
          },
        ],
      ]),
      makeJob: (type) => {
        if (type !== 'fake') return null;
        const job = new FakeJob();
        job.files = ['kept.gbr'];
        return job;
      },
    });

    const [first, second] = results[0]?.jobs ?? [];
    expect(first?.messages).toEqual(['no job of type "not-a-job" is ported yet']);
    expect(second?.ok).toBe(true);
    expect(results[0]?.files.map((f) => f.path)).toEqual(['/tmp/out/kept.gbr']);
    // One job failed, so the destination is not a success, whatever it wrote.
    expect(results[0]?.ok).toBe(false);
  });

  it("clears a job's outputs before it runs, so a second run does not double them", () => {
    const set = new JOBSET('twice.kicad_jobset');
    set.AddNewJob('a', 'fake');
    const destination = set.AddNewDestination('d', 'folder');
    destination.outputPath = '/tmp/out';

    const job = new FakeJob();
    job.files = ['one.gbr'];
    const options = {
      executors: new Map([['fake', executorFor(job)]]) as ReadonlyMap<string, JobExecutor>,
      makeJob: () => job,
    };

    const first = runJobset(set, options);
    const second = runJobset(set, options);

    expect(first[0]?.files.map((f) => f.path)).toEqual(['/tmp/out/one.gbr']);
    expect(second[0]?.files.map((f) => f.path)).toEqual(['/tmp/out/one.gbr']);
    expect(job.runs).toBe(2);
  });

  it('archives a destination into one file, through the writer it was given', () => {
    const set = new JOBSET('zip.kicad_jobset');
    set.AddNewJob('a', 'fake');
    const destination = set.AddNewDestination('d', 'archive');
    destination.outputPath = '/tmp/out';

    const results = runJobset(set, {
      executors: new Map([
        [
          'fake',
          (job) => {
            (job as FakeJob).run();
            return { ok: true };
          },
        ],
      ]),
      makeJob: () => {
        const job = new FakeJob();
        job.files = ['a.gbr', 'b.drl'];
        return job;
      },
      zip: () => new Uint8Array([9, 9]),
    });

    expect(results[0]?.files).toEqual([{ path: '/tmp/out.zip', bytes: new Uint8Array([9, 9]) }]);
    expect(results[0]?.ok).toBe(true);
  });
});
