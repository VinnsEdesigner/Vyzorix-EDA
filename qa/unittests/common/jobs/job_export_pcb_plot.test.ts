// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * The plot job family: `JOB_EXPORT_PCB_PLOT`, its Gerber subclasses and the
 * drill job, pinned against `common/jobs/job_export_pcb_*.cpp` at tag 10.0.6.
 *
 * Three things here are easy to get wrong and are therefore tested:
 *
 * - the layer lists are **arrays of layer names**, not a hex mask;
 * - the drill job's keys are **flat keys with dots in them**
 *   (`excellon.mirror_y`), because `JOB_PARAM::ToJson` writes `j[m_jsonPath]`;
 * - a Gerber's `plot_drawing_sheet` is false while the *registered default* is
 *   true, so a file that omits the key still reads back true — upstream's own
 *   behaviour, kept.
 */
import { describe, expect, it } from 'vitest';
import { JOB_EXPORT_PCB_DRILL } from '@vyzorix/common/jobs/job_export_pcb_drill.js';
import { JOB_EXPORT_PCB_GERBER } from '@vyzorix/common/jobs/job_export_pcb_gerber.js';
import { JOB_EXPORT_PCB_GERBERS } from '@vyzorix/common/jobs/job_export_pcb_gerbers.js';
import { JOB_REGISTRY } from '@vyzorix/common/jobs/job_registry.js';

describe('JOB_EXPORT_PCB_GERBERS', () => {
  it('starts from the plot defaults and its own job-file switch', () => {
    const job = new JOB_EXPORT_PCB_GERBERS();
    const json = job.ToJson();

    expect(job.GetType()).toBe('gerbers');
    expect(job.GetDefaultDescription()).toBe('Export Gerbers');
    expect(job.GetConfiguredOutputPath()).toBe('');

    // The plot base's defaults, as the constructor sets them.
    expect(json.mirror).toBe(false);
    expect(json.black_and_white).toBe(false);
    expect(json.plot_footprint_values).toBe(true);
    expect(json.plot_ref_des).toBe(true);
    expect(json.sketch_dnp_footprints_on_fab_layers).toBe(true);
    expect(json.crossout_dnp_footprints_on_fab_layers).toBe(true);
    expect(json.drill_shape).toBe('full');
    expect(json.layers).toEqual([]);
    expect(json.layers_to_include_on_all_layers).toEqual([]);

    // The Gerber base's defaults.
    expect(json.include_netlist_attributes).toBe(true);
    expect(json.use_x2_format).toBe(true);
    expect(json.precision).toBe(5);

    // A Gerber is not a drawing: the member is false...
    expect(json.plot_drawing_sheet).toBe(false);
    // ...and the job's own switch.
    expect(json.create_gerber_job_file).toBe(true);
  });

  it('keeps the registered default of plot_drawing_sheet when the key is absent', () => {
    const job = new JOB_EXPORT_PCB_GERBERS();
    job.FromJson({ precision: 6 });

    // The subclass turned the member off, but the parameter was registered with
    // true, so a missing key restores true — as upstream does.
    expect(job.plotDrawingSheet).toBe(true);
    expect(job.precision).toBe(6);
  });

  it('reads a layer list as names, dropping anything that is not one', () => {
    const job = new JOB_EXPORT_PCB_GERBERS();
    job.FromJson({ layers: ['F.Cu', 44, 'Edge.Cuts', null] });

    expect(job.plotLayerSequence).toEqual(['F.Cu', 'Edge.Cuts']);
  });

  it('round-trips every setting it writes', () => {
    const written = new JOB_EXPORT_PCB_GERBERS();
    written.plotLayerSequence = ['F.Cu', 'B.Cu'];
    written.plotOnAllLayersSequence = ['Edge.Cuts'];
    written.mirror = true;
    written.negative = true;
    written.drillShapeOption = 'small';
    written.createJobsFile = false;
    written.precision = 4;

    const read = new JOB_EXPORT_PCB_GERBERS();
    read.FromJson(written.ToJson());

    expect(read.ToJson()).toEqual(written.ToJson());
  });
});

describe('JOB_EXPORT_PCB_GERBER', () => {
  it("is one layer's Gerber, with its own type name", () => {
    const job = new JOB_EXPORT_PCB_GERBER();
    expect(job.GetType()).toBe('gerber');
    expect(job.GetDefaultDescription()).toBe('Export single Gerber');
    // `JOB_EXPORT_PCB_PLOT( ..., false )`: a single Gerber is one file.
    expect(job.outputPathIsDirectory).toBe(false);
  });
});

describe('JOB_EXPORT_PCB_DRILL', () => {
  it("starts at the constructor's defaults, with flat dotted keys", () => {
    const job = new JOB_EXPORT_PCB_DRILL();
    const json = job.ToJson();

    expect(job.GetType()).toBe('drill');
    expect(job.GetDefaultDescription()).toBe('Export drill data');
    // `JOB( "drill", true )`: a drill run writes a directory.
    expect(job.outputPathIsDirectory).toBe(true);

    expect(json).toEqual({
      description: '',
      output_dir: '',
      'excellon.mirror_y': false,
      'excellon.minimal_header': false,
      'excellon.combine_pth_npth': true,
      'excellon.oval_drill_route': false,
      format: 'excellon',
      drill_origin: 'abs',
      units: 'in',
      zero_format: 'decimal',
      generate_map: false,
      generate_tenting: false,
      map_format: 'pdf',
      gerber_precision: 5,
      generate_report: false,
      report_filename: '',
    });
    // The dotted keys are flat: no nested object was invented.
    expect(json.excellon).toBeUndefined();
  });

  it('round-trips the dotted keys it writes', () => {
    const written = new JOB_EXPORT_PCB_DRILL();
    written.excellonMirrorY = true;
    written.format = 'gerber';
    written.units = 'mm';
    written.zeroFormat = 'keep_zeros';
    written.generateMap = true;
    written.mapFormat = 'svg';

    const read = new JOB_EXPORT_PCB_DRILL();
    read.FromJson(written.ToJson());

    expect(read.ToJson()).toEqual(written.ToJson());
    expect(read.excellonMirrorY).toBe(true);
  });
});

describe('the registry', () => {
  it('knows the job types this build ported, and no others', () => {
    // The full list lives in job_export_pcb_rest.test.ts; here, the family this
    // file ports is present and an unported type is still null.
    const known = JOB_REGISTRY.GetKnownTypes();
    for (const type of ['pcb_export_drill', 'pcb_export_gerbers']) expect(known).toContain(type);
    // `pcb_export_gerber` (one layer's Gerber) has no REGISTER_JOB at 10.0.6, so
    // it is not a jobset type and is absent by design.
    expect(known).not.toContain('gerber');
    expect(JOB_REGISTRY.CreateInstance('pcb_export_gerbers')).toBeInstanceOf(JOB_EXPORT_PCB_GERBERS);
    expect(JOB_REGISTRY.CreateInstance('pcb_export_drill')).toBeInstanceOf(JOB_EXPORT_PCB_DRILL);
    // A type upstream has and this build does not is null, not a throw.
    expect(JOB_REGISTRY.CreateInstance('pcb_drc')).toBeNull();
  });
});
