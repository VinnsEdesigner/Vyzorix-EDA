// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * JOB_EXPORT_PCB_SVG and JOB_EXPORT_PCB_STATS, pinned against
 * `common/jobs/job_export_pcb_svg.cpp` and `job_export_pcb_stats.cpp` at tag
 * 10.0.6.
 *
 * Two defaults here are load-bearing: the SVG job turns `plot_drawing_sheet`
 * back on (a drawing wants its frame, unlike a Gerber), and the stats job's
 * default name carries `_statistics`, so a run cannot overwrite the ERC/DRC
 * report beside it.
 */
import { describe, expect, it } from 'vitest';
import { JOB_EXPORT_PCB_STATS } from '@vyzorix/common/jobs/job_export_pcb_stats.js';
import { JOB_EXPORT_PCB_SVG } from '@vyzorix/common/jobs/job_export_pcb_svg.js';
import { JOB_REGISTRY } from '@vyzorix/common/jobs/job_registry.js';

describe('JOB_EXPORT_PCB_SVG', () => {
  it('starts at its own defaults, with the drawing sheet back on', () => {
    const job = new JOB_EXPORT_PCB_SVG();
    const json = job.ToJson();

    expect(job.GetType()).toBe('svg');
    expect(job.GetDefaultDescription()).toBe('Export SVG');
    // `JOB_EXPORT_PCB_PLOT( ..., false )`: one file, or one per layer.
    expect(job.outputPathIsDirectory).toBe(false);

    expect(json.fit_page_to_board).toBe(false);
    expect(json.precision).toBe(4);
    expect(json.gen_mode).toBe('single');
    expect(json.color_theme).toBe('');
    expect(json.scale).toBe(1);

    // The Gerber job turns it off; this one turns it on.
    expect(json.plot_drawing_sheet).toBe(true);
  });

  it('round-trips the settings it adds', () => {
    const written = new JOB_EXPORT_PCB_SVG();
    written.fitPageToBoard = true;
    written.precision = 2;
    written.genMode = 'multi';
    written.colorTheme = 'KiCad Default';
    written.plotLayerSequence = ['F.Cu'];

    const read = new JOB_EXPORT_PCB_SVG();
    read.FromJson(written.ToJson());
    expect(read.ToJson()).toEqual(written.ToJson());
  });
});

describe('JOB_EXPORT_PCB_STATS', () => {
  it("starts at the constructor's defaults", () => {
    const job = new JOB_EXPORT_PCB_STATS();

    expect(job.GetType()).toBe('stats');
    expect(job.GetDefaultDescription()).toBe('Export board statistics');
    expect(job.outputPathIsDirectory).toBe(false);
    expect(job.ToJson()).toEqual({
      description: '',
      output_filename: '',
      output_format: 'report',
      units: 'mm',
      exclude_footprints_without_pads: false,
      subtract_holes_from_board: false,
      subtract_holes_from_copper: false,
    });
  });

  it('names its default output `<board>_statistics`, so it cannot clobber a report', () => {
    const job = new JOB_EXPORT_PCB_STATS();

    job.SetDefaultOutputPath('buck.kicad_pcb');
    expect(job.GetConfiguredOutputPath()).toBe('buck_statistics.rpt');

    job.format = 'json';
    job.SetDefaultOutputPath('buck');
    expect(job.GetConfiguredOutputPath()).toBe('buck_statistics.json');
  });

  it('round-trips its settings', () => {
    const written = new JOB_EXPORT_PCB_STATS();
    written.format = 'json';
    written.units = 'in';
    written.excludeFootprintsWithoutPads = true;
    written.subtractHolesFromBoardArea = true;

    const read = new JOB_EXPORT_PCB_STATS();
    read.FromJson(written.ToJson());
    expect(read.ToJson()).toEqual(written.ToJson());
  });

  it('is registered, with the SVG job', () => {
    const known = JOB_REGISTRY.GetKnownTypes();
    expect(known).toContain('pcb_export_svg');
    expect(known).toContain('pcb_export_stats');
    expect(JOB_REGISTRY.CreateInstance('pcb_export_svg')).toBeInstanceOf(JOB_EXPORT_PCB_SVG);
    expect(JOB_REGISTRY.CreateInstance('pcb_export_stats')).toBeInstanceOf(JOB_EXPORT_PCB_STATS);
  });
});
