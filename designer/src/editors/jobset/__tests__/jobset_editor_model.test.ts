// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * The jobset editor's model: the edits, without the dialog.
 *
 * Pinned to `panel_jobset.cpp`'s rules where they are not obvious: a removed
 * job leaves every destination that named it, and an empty `only` list means
 * "every job", so unchecking the last one must not silently flip the
 * destination back to running all of them.
 */
import { describe, expect, it } from 'vitest';
import { JOBSET, JOBSET_DESTINATION, JOBSET_JOB } from '@vyzorix/common/jobs/jobset.js';
import {
  addDestination,
  addJob,
  cloneJobset,
  destinationIncludesJob,
  jobsetJobTypes,
  jobsetText,
  jobTypeLabel,
  removeDestination,
  removeJob,
  setDestinationPath,
  setJobSettings,
  toggleDestinationJob,
} from '../jobset_editor_model.js';

function sample(): JOBSET {
  const jobset = new JOBSET('fab.kicad_jobset');
  jobset.jobs = [
    new JOBSET_JOB('a', 'pcb_export_pos', { side: 'both' }, ''),
    new JOBSET_JOB('b', 'pcb_export_gerbers', {}, ''),
  ];
  const dest = new JOBSET_DESTINATION('d', 'folder');
  dest.outputPath = 'out/';
  jobset.destinations = [dest];
  return jobset;
}

describe('the type list', () => {
  it('offers jobset types only, never a command or a deprecated entry', () => {
    const types = jobsetJobTypes();
    expect(types).toContain('pcb_export_pos');
    expect(types).toContain('sch_export_bom');
    expect(types).not.toContain('fp_export_svg'); // a kicad-cli command
    expect(types).not.toContain('sch_export_plot_hpgl'); // deprecated
  });

  it('names a type from the registry title', () => {
    expect(jobTypeLabel('pcb_export_pos')).toBe('PCB: Export Position Data');
    expect(jobTypeLabel('not-a-type')).toBe('not-a-type');
  });
});

describe('adding and removing jobs', () => {
  it('adds a job at its own defaults, and leaves the original alone', () => {
    const before = sample();
    const after = addJob(before, 'pcb_export_stats', 'c');

    expect(before.jobs).toHaveLength(2);
    expect(after.jobs).toHaveLength(3);

    const added = after.jobs[2]!;
    expect(added.type).toBe('pcb_export_stats');
    // A stats job writes one file, so its base key is `output_filename`.
    expect(added.settings.output_filename).toBe('');
    expect(added.settings.output_format).toBe('report');
  });

  it('removes a job from every destination that named it', () => {
    const before = sample();
    before.destinations[0]!.only = ['a', 'b'];

    const after = removeJob(before, 'a');
    expect(after.jobs.map((j) => j.id)).toEqual(['b']);
    expect(after.destinations[0]!.only).toEqual(['b']);
    // The original is untouched.
    expect(before.destinations[0]!.only).toEqual(['a', 'b']);
  });
});

describe('destinations', () => {
  it('adds and removes one', () => {
    const added = addDestination(sample(), 'archive', 'z');
    expect(added.destinations.map((d) => d.type)).toEqual(['folder', 'archive']);

    const removed = removeDestination(added, 'z');
    expect(removed.destinations.map((d) => d.id)).toEqual(['d']);
  });

  it('sets the output path', () => {
    expect(setDestinationPath(sample(), 'd', 'gerbers/').destinations[0]!.outputPath).toBe(
      'gerbers/',
    );
  });

  it('treats an empty `only` list as "every job"', () => {
    const jobset = sample();
    const dest = jobset.destinations[0]!;
    expect(destinationIncludesJob(dest, 'a')).toBe(true);
    expect(destinationIncludesJob(dest, 'b')).toBe(true);
  });

  it('materialises the "all" set when one job is unchecked', () => {
    const after = toggleDestinationJob(sample(), 'd', 'a');
    // `a` is out, `b` stays; the list is now explicit rather than "all".
    expect(after.destinations[0]!.only).toEqual(['b']);
    expect(destinationIncludesJob(after.destinations[0]!, 'a')).toBe(false);
    expect(destinationIncludesJob(after.destinations[0]!, 'b')).toBe(true);
  });

  it('refuses to uncheck the last included job, because empty means all', () => {
    const one = sample();
    one.destinations[0]!.only = ['a'];

    const after = toggleDestinationJob(one, 'd', 'a');
    // Not emptied: that would silently mean "run every job".
    expect(after.destinations[0]!.only).toEqual(['a']);
  });

  it('checks a job back in', () => {
    const subset = sample();
    subset.destinations[0]!.only = ['b'];

    const after = toggleDestinationJob(subset, 'd', 'a');
    expect(after.destinations[0]!.only).toEqual(['b', 'a']);
  });
});

describe('settings and text', () => {
  it('replaces a job settings object without aliasing the caller\'s', () => {
    const settings = { side: 'front' };
    const after = setJobSettings(sample(), 'a', settings);
    settings.side = 'back';

    expect(after.jobs[0]!.settings.side).toBe('front');
  });

  it('round-trips through the file text', () => {
    const jobset = sample();
    const text = jobsetText(jobset);
    expect(text).toContain('pcb_export_pos');
    expect(text).toContain('out/');
  });

  it('a clone is independent', () => {
    const before = sample();
    const copy = cloneJobset(before);
    copy.jobs[0]!.settings.side = 'front';
    expect(before.jobs[0]!.settings.side).toBe('both');
  });
});
