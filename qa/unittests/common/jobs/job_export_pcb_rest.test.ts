// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * The rest of the board's export jobs — PDF, PostScript, DXF, HPGL, GenCAD,
 * IPC-D-356, IPC-2581, ODB++ and the 3D model — pinned against
 * `common/jobs/job_export_pcb_*.cpp` at tag 10.0.6.
 *
 * The one interesting default: the 3D job's `EXPORTER_STEP_PARAMS` cannot be
 * imported here (this package sits below `pcbnew`), so its defaults are written
 * out in the job. The last test compares them field by field to the exporter's
 * own `defaultStepParams()`, so the copy cannot drift.
 */
import { describe, expect, it } from 'vitest';
import { JOB_EXPORT_PCB_3D, defaultJob3dParams } from '@vyzorix/common/jobs/job_export_pcb_3d.js';
import { JOB_EXPORT_PCB_DXF } from '@vyzorix/common/jobs/job_export_pcb_dxf.js';
import { JOB_EXPORT_PCB_GENCAD } from '@vyzorix/common/jobs/job_export_pcb_gencad.js';
import { JOB_EXPORT_PCB_HPGL } from '@vyzorix/common/jobs/job_export_pcb_hpgl.js';
import { JOB_EXPORT_PCB_IPC2581 } from '@vyzorix/common/jobs/job_export_pcb_ipc2581.js';
import { JOB_EXPORT_PCB_IPCD356 } from '@vyzorix/common/jobs/job_export_pcb_ipcd356.js';
import { JOB_EXPORT_PCB_ODB } from '@vyzorix/common/jobs/job_export_pcb_odb.js';
import { JOB_EXPORT_PCB_PDF } from '@vyzorix/common/jobs/job_export_pcb_pdf.js';
import { JOB_EXPORT_PCB_PS } from '@vyzorix/common/jobs/job_export_pcb_ps.js';
import { JOB_REGISTRY } from '@vyzorix/common/jobs/job_registry.js';
import { defaultStepParams } from '@vyzorix/pcbnew/exporters/step/exporter_step.js';
import { OUTPUT_FORMAT } from '@vyzorix/pcbnew/exporters/step/step_pcb_model.js';

describe('the plot family', () => {
  it('each job carries its own defaults and its own description', () => {
    const pdf = new JOB_EXPORT_PCB_PDF();
    expect(pdf.GetType()).toBe('pdf');
    expect(pdf.GetDefaultDescription()).toBe('Export PDF');
    expect(pdf.ToJson().pdf_gen_mode).toBe('all-layers-one-file');
    expect(pdf.ToJson().pdf_metadata).toBe(true);
    expect(pdf.ToJson().single_document).toBe(false);
    expect(pdf.ToJson().background_color).toBe('rgba(0,0,0,0)');
    // A Gerber and an SVG both turn the drawing sheet off/on; PDF is off.
    expect(pdf.ToJson().plot_drawing_sheet).toBe(false);

    const ps = new JOB_EXPORT_PCB_PS();
    // `JOB_EXPORT_PCB_PLOT( PLOT_FORMAT::POST, "ps", false )`: the type is `ps`.
    expect(ps.GetType()).toBe('ps');
    expect(ps.GetDefaultDescription()).toBe('Export Postscript');
    expect(ps.ToJson().gen_mode).toBe('multi');
    expect(ps.ToJson().use_global_settings).toBe(true);

    const dxf = new JOB_EXPORT_PCB_DXF();
    expect(dxf.GetType()).toBe('dxf');
    expect(dxf.ToJson().units).toBe('in');
    expect(dxf.ToJson().polygon_mode).toBe(true);

    // HPGL adds nothing of its own — it is the format, and nothing else.
    const hpgl = new JOB_EXPORT_PCB_HPGL();
    expect(hpgl.GetType()).toBe('hpgl');
    expect(hpgl.GetDefaultDescription()).toBe('Export HPGL');
    // The plot base's nineteen parameters plus the base JOB's description and
    // output path, and not one of its own.
    expect(Object.keys(hpgl.ToJson())).toHaveLength(21);
  });

  it('round-trips what they write', () => {
    const written = new JOB_EXPORT_PCB_DXF();
    written.dxfUnits = 'mm';
    written.genMode = 'single';
    written.plotLayerSequence = ['F.Cu'];

    const read = new JOB_EXPORT_PCB_DXF();
    read.FromJson(written.ToJson());
    expect(read.ToJson()).toEqual(written.ToJson());
  });
});

describe('the non-plot jobs', () => {
  it('gencad, ipcd356, ipc2581 and odb carry their defaults', () => {
    const gencad = new JOB_EXPORT_PCB_GENCAD();
    expect(gencad.GetType()).toBe('gencad');
    expect(gencad.ToJson()).toEqual({
      description: '',
      output_filename: '',
      flip_bottom_pads: false,
      use_individual_shapes: false,
      store_origin_coords: false,
      use_drill_origin: false,
      use_unique_pins: false,
    });

    const d356 = new JOB_EXPORT_PCB_IPCD356();
    expect(d356.GetType()).toBe('ipcd356');
    expect(d356.GetDefaultDescription()).toBe('Export IPC-D-356');

    const ipc = new JOB_EXPORT_PCB_IPC2581();
    expect(ipc.GetType()).toBe('ipc2581');
    const ipcJson = ipc.ToJson();
    expect(ipcJson.units).toBe('mm');
    expect(ipcJson.version).toBe('c');
    expect(ipcJson.precision).toBe(6);
    expect(ipcJson['field_bom_map.internal_id']).toBe('');

    const odb = new JOB_EXPORT_PCB_ODB();
    expect(odb.GetType()).toBe('odb');
    expect(odb.ToJson().compression).toBe('zip');
    expect(odb.ToJson().precision).toBe(4);
  });

  it('reads the enums it writes back into the numeric values the dialogs use', () => {
    const job = new JOB_EXPORT_PCB_IPC2581();
    job.FromJson({ units: 'in', version: 'b' });
    expect(job.ToJson().units).toBe('in');
    expect(job.ToJson().version).toBe('b');
  });
});

describe('JOB_EXPORT_PCB_3D', () => {
  it('starts as "unknown" format, so the output name decides', () => {
    const job = new JOB_EXPORT_PCB_3D();
    expect(job.GetType()).toBe('3d');
    expect(job.GetDefaultDescription()).toBe('Export 3D Model');
    expect(job.ToJson().format).toBe('unknown');
    expect(job.ToJson().vrml_units).toBe('m');
  });

  it('round-trips its 34 settings, origin included', () => {
    const written = new JOB_EXPORT_PCB_3D();
    written.format = 'vrml';
    written.vrmlUnits = 'mm';
    written.hasUserOrigin = true;
    written.params3d.origin = { x: 12_000_000, y: -3_000_000 };
    written.params3d.exportTracksVias = true;

    const read = new JOB_EXPORT_PCB_3D();
    read.FromJson(written.ToJson());
    expect(read.ToJson()).toEqual(written.ToJson());
    // The origin crosses the file as millimetres and lives as board units.
    expect(read.ToJson()['user_origin.x']).toBe(12);
    expect(read.params3d.origin.x).toBe(12_000_000);
  });

  it("has the exporter's own defaults, field for field", () => {
    // The job cannot import `defaultStepParams` (common sits below pcbnew), so it
    // carries a copy. This is what stops the copy drifting.
    const fromExporter = defaultStepParams();
    const fromJob = defaultJob3dParams();

    for (const key of Object.keys(fromExporter) as (keyof typeof fromExporter)[]) {
      if (key === 'format') continue; // checked below: the exporter holds an enum
      expect(fromJob[key as keyof typeof fromJob], key).toEqual(fromExporter[key]);
    }

    // The one field with two spellings: the exporter holds `OUTPUT_FORMAT`, the
    // job holds the name that goes in the file.
    expect(fromExporter.format).toBe(OUTPUT_FORMAT.FMT_OUT_STEP);
    expect(fromJob.format).toBe('step');
  });
});

describe('the registry', () => {
  it('knows every jobset type this build ports, under its registry name', () => {
    // The file stores the REGISTER_JOB name (`pcb_export_pos`), not `GetType()`
    // (`pos`), and `pcb_export_gerber` is not a registered type at all.
    expect(JOB_REGISTRY.GetKnownTypes()).toEqual([
      'pcb_export_3d',
      'pcb_export_drill',
      'pcb_export_dxf',
      'pcb_export_gencad',
      'pcb_export_gerbers',
      'pcb_export_hpgl',
      'pcb_export_ipc2581',
      'pcb_export_ipcd356',
      'pcb_export_odb',
      'pcb_export_pdf',
      'pcb_export_pos',
      'pcb_export_ps',
      'pcb_export_stats',
      'pcb_export_svg',
      'sch_erc',
      'sch_export_bom',
      'sch_export_netlist',
      'sch_export_plot_dxf',
      'sch_export_plot_hpgl',
      'sch_export_plot_pdf',
      'sch_export_plot_ps',
      'sch_export_plot_svg',
    ]);
  });
});
