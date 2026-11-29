// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * JOBSET: the `.kicad_jobset` file.
 *
 * The schema is pinned against `common/jobs/jobset.cpp` at tag 10.0.6 — the two
 * list keys (`jobs`, `outputs`, not "destinations"), the per-item keys, the
 * destination type names, and the two lookups whose behaviour is not obvious:
 * an empty `only` means every job, and an ambiguous destination name is refused
 * rather than resolved.
 *
 * The settings of a job type nobody has ported yet must survive a round trip.
 * That is the test that matters: a reader that keeps only what it understands
 * silently rewrites the user's file.
 */
import { describe, expect, it } from 'vitest';
import {
  JOBS_FILE_SCHEMA_VERSION,
  JOBSET,
  JOBSET_DESTINATION,
  JOBSET_JOB,
  jobsetToJson,
  parseJobset,
  serialiseJobset,
} from '@vyzorix/common/jobs/jobset.js';

const KICAD_WRITTEN = `{
  "meta": {
    "filename": "fabrication.kicad_jobset",
    "version": 1
  },
  "jobs": [
    {
      "id": "3c1f9a5e-0d3a-4d0f-9d7a-1a2b3c4d5e6f",
      "type": "gerbers",
      "description": "",
      "settings": { "plot_footprint_refs": true, "output_path": "" }
    },
    {
      "id": "8b7a6f5e-4d3c-4b2a-9f8e-7d6c5b4a3f2e",
      "type": "drill",
      "description": "Drill files",
      "settings": { "units": "mm" }
    }
  ],
  "outputs": [
    {
      "id": "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d",
      "type": "folder",
      "only": [],
      "description": "",
      "output_path": "/tmp/fab"
    },
    {
      "id": "b2c3d4e5-f6a7-4b8c-9d0e-1f2a3b4c5d6e",
      "type": "archive",
      "only": ["8b7a6f5e-4d3c-4b2a-9f8e-7d6c5b4a3f2e"],
      "description": "Drill only",
      "output_path": "/tmp/drill.zip"
    }
  ]
}`;

describe('parseJobset', () => {
  it('reads what KiCad wrote, without complaints', () => {
    const { jobset, problems } = parseJobset(KICAD_WRITTEN, 'fabrication.kicad_jobset');

    expect(problems).toEqual([]);
    expect(jobset.jobs).toHaveLength(2);
    expect(jobset.jobs[0]?.type).toBe('gerbers');
    expect(jobset.jobs[1]?.type).toBe('drill');
    expect(jobset.destinations).toHaveLength(2);
    expect(jobset.destinations[1]?.type).toBe('archive');
    expect(jobset.destinations[1]?.only).toEqual(['8b7a6f5e-4d3c-4b2a-9f8e-7d6c5b4a3f2e']);
    // The settings of a job type nobody has ported yet are still there.
    expect(jobset.jobs[0]?.settings).toEqual({ plot_footprint_refs: true, output_path: '' });
  });

  it('keeps settings it does not understand, and writes them back unchanged', () => {
    const { jobset } = parseJobset(KICAD_WRITTEN);
    const text = serialiseJobset(jobset);
    const reread = parseJobset(text).jobset;

    expect(reread.jobs.map((j) => j.settings)).toEqual(jobset.jobs.map((j) => j.settings));
    expect(reread.jobs[0]?.settings).toEqual({ plot_footprint_refs: true, output_path: '' });
    // Round-tripping is stable: serialising the reread gives the same bytes.
    expect(serialiseJobset(reread)).toBe(text);
  });

  it('writes the schema version and the two list keys KiCad reads', () => {
    const { jobset } = parseJobset(KICAD_WRITTEN);
    const json = jobsetToJson(jobset) as Record<string, unknown>;

    expect(Object.keys(json)).toEqual(['meta', 'jobs', 'outputs']);
    expect((json.meta as { version: number }).version).toBe(JOBS_FILE_SCHEMA_VERSION);
  });

  it('reports a malformed job and keeps the ones that parsed', () => {
    const broken = JSON.parse(KICAD_WRITTEN) as Record<string, unknown>;
    (broken.jobs as unknown[])[1] = { id: 'x' };

    const { jobset, problems } = parseJobset(JSON.stringify(broken));

    expect(jobset.jobs).toHaveLength(1);
    expect(problems).toEqual([{ path: 'jobs[1].type', message: 'a job needs a type' }]);
  });

  it('refuses a destination type it does not know, by name', () => {
    const broken = JSON.parse(KICAD_WRITTEN) as Record<string, unknown>;
    (broken.outputs as unknown[])[0] = { id: 'x', type: 'ftp', only: [] };

    const { jobset, problems } = parseJobset(JSON.stringify(broken));

    expect(jobset.destinations).toHaveLength(1);
    expect(problems[0]?.path).toBe('outputs[0].type');
    expect(problems[0]?.message).toContain('"ftp"');
  });

  it('says so rather than throwing when the file is not JSON', () => {
    const { jobset, problems } = parseJobset('{ not json');
    expect(jobset.jobs).toHaveLength(0);
    expect(problems[0]?.path).toBe('$');
  });
});

describe('the two lookups the runner needs', () => {
  const jobset = new JOBSET('x.kicad_jobset');
  const gerbers = jobset.AddNewJob('id-gerbers', 'gerbers');
  const drill = jobset.AddNewJob('id-drill', 'drill');

  it('an empty "only" means every job, in file order', () => {
    const destination = jobset.AddNewDestination('d1', 'folder');
    expect(jobset.GetJobsForDestination(destination).map((j) => j.id)).toEqual([
      'id-gerbers',
      'id-drill',
    ]);
  });

  it('a non-empty "only" selects those jobs, in the order the list gives', () => {
    const destination = jobset.AddNewDestination('d2', 'folder');
    destination.only = ['id-drill', 'id-gerbers'];
    expect(jobset.GetJobsForDestination(destination).map((j) => j.id)).toEqual([
      'id-drill',
      'id-gerbers',
    ]);

    destination.only = ['id-drill', 'not-a-job'];
    expect(jobset.GetJobsForDestination(destination).map((j) => j.id)).toEqual(['id-drill']);
    expect(drill.type).toBe('drill');
    expect(gerbers.type).toBe('gerbers');
  });

  it('finds a destination by id or by description, and refuses an ambiguous name', () => {
    const other = new JOBSET('y.kicad_jobset');
    const one = other.AddNewDestination('id-one', 'folder');
    one.SetDescription('Outputs');
    const two = other.AddNewDestination('id-two', 'archive');
    two.SetDescription('Outputs');

    // Two destinations share a description: upstream returns null rather than
    // picking one, and so do we.
    expect(other.FindDestination('Outputs')).toBeNull();
    expect(other.FindDestination('id-one')).toBe(one);
    expect(other.FindDestination('nothing')).toBeNull();
  });

  it('stores a default description as empty, as SetDescription does', () => {
    const destination = new JOBSET_DESTINATION('id', 'archive');
    destination.SetDescription('Archive');
    expect(destination.GetDescription()).toBe('Archive');
    expect(destination.GetPathInfo()).toBe('');

    destination.SetDescription('Nightly zip');
    expect(destination.GetDescription()).toBe('Nightly zip');
  });

  it('will not run a destination with no output path', () => {
    const destination = new JOBSET_DESTINATION('id', 'folder');
    expect(destination.OutputPrecheck()).toBe(false);
    destination.outputPath = '/tmp/out';
    expect(destination.OutputPrecheck()).toBe(true);
  });
});

describe('the file itself', () => {
  it('moves and removes jobs the way the editor does', () => {
    const jobset = new JOBSET('m.kicad_jobset');
    jobset.AddNewJob('a', 'gerbers');
    jobset.AddNewJob('b', 'drill');
    jobset.AddNewJob('c', 'position');

    jobset.MoveJobDown(0);
    expect(jobset.jobs.map((j) => j.id)).toEqual(['b', 'a', 'c']);
    jobset.MoveJobUp(2);
    expect(jobset.jobs.map((j) => j.id)).toEqual(['b', 'c', 'a']);

    // The ends are no-ops, not errors.
    jobset.MoveJobUp(0);
    jobset.MoveJobDown(2);
    expect(jobset.jobs.map((j) => j.id)).toEqual(['b', 'c', 'a']);

    jobset.RemoveJob(1);
    expect(jobset.jobs.map((j) => j.id)).toEqual(['b', 'a']);
  });

  it('compares jobs and destinations by type, as upstream does', () => {
    expect(new JOBSET_JOB('1', 'gerbers').equals(new JOBSET_JOB('2', 'gerbers'))).toBe(true);
    expect(new JOBSET_JOB('1', 'gerbers').equals(new JOBSET_JOB('1', 'drill'))).toBe(false);
    expect(
      new JOBSET_DESTINATION('1', 'folder').equals(new JOBSET_DESTINATION('2', 'folder')),
    ).toBe(true);
  });
});
