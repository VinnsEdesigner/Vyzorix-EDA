// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * JOB_EXPORT_PCB_POS: the position job's settings.
 *
 * Pinned against `common/jobs/job_export_pcb_pos.cpp` at tag 10.0.6: the twelve
 * JSON keys and their defaults, the description a jobset shows when none is
 * stored, and the file name a run defaults to for each of the three formats.
 * The defaults matter more than they look — a jobset written before a key
 * existed must load with the value upstream would have used, not with whatever
 * `undefined` happens to become.
 */
import { describe, expect, it } from 'vitest';
import { JOB_EXPORT_PCB_POS } from '@vyzorix/common/jobs/job_export_pcb_pos.js';
import { JOB_REGISTRY } from '@vyzorix/common/jobs/job_registry.js';

describe('JOB_EXPORT_PCB_POS', () => {
  it('starts at the defaults its constructor sets', () => {
    const job = new JOB_EXPORT_PCB_POS();

    expect(job.GetType()).toBe('pos');
    expect(job.GetDefaultDescription()).toBe('Export position data');
    expect(job.ToJson()).toEqual({
      // `JOB::JOB` (`job.cpp:29-52`): every job carries its description and its
      // output path, so a position jobset's `output_filename` reaches the run.
      description: '',
      output_filename: '',
      use_drill_place_file_origin: true,
      smd_only: false,
      exclude_footprints_with_th: false,
      exclude_dnp: false,
      exclude_bom: false,
      negate_bottom_x: false,
      single_file: false,
      gerber_board_edge: true,
      side: 'both',
      units: 'mm',
      format: 0,
      variant: '',
    });
  });

  it('keeps the default for a key the file does not carry', () => {
    const job = new JOB_EXPORT_PCB_POS();
    job.FromJson({ format: 1, side: 'front' });

    expect(job.format).toBe(1);
    expect(job.side).toBe('front');
    // Absent keys fall back to the constructor's value, not to undefined.
    expect(job.gerberBoardEdge).toBe(true);
    expect(job.units).toBe('mm');
  });

  it('reads back everything it writes', () => {
    const written = new JOB_EXPORT_PCB_POS();
    written.smdOnly = true;
    written.excludeDNP = true;
    written.negateBottomX = true;
    written.units = 'in';
    written.format = 2;
    written.variant = 'nightly';

    const read = new JOB_EXPORT_PCB_POS();
    read.FromJson(written.ToJson());

    expect(read.ToJson()).toEqual(written.ToJson());
  });

  it('names the default output file by format', () => {
    const job = new JOB_EXPORT_PCB_POS();

    job.SetDefaultOutputPath('board');
    expect(job.GetConfiguredOutputPath()).toBe('board.pos');

    job.format = 1; // CSV
    job.SetDefaultOutputPath('board');
    expect(job.GetConfiguredOutputPath()).toBe('board.csv');

    job.format = 2; // Gerber
    job.SetDefaultOutputPath('board.kicad_pcb');
    expect(job.GetConfiguredOutputPath()).toBe('board.gbr');
  });

  it('is the job a `pcb_export_pos` jobset entry builds', () => {
    // The file stores the REGISTER_JOB name, not `GetType()`.
    expect(JOB_REGISTRY.GetKnownTypes()).toContain('pcb_export_pos');
    expect(JOB_REGISTRY.GetDocumentKind('pcb_export_pos')).toBe('board');
    const job = JOB_REGISTRY.CreateInstance('pcb_export_pos');
    expect(job).toBeInstanceOf(JOB_EXPORT_PCB_POS);
    // A type this build has not ported is still null, not a throw.
    expect(JOB_REGISTRY.CreateInstance('pcb_drc')).toBeNull();
  });
});
