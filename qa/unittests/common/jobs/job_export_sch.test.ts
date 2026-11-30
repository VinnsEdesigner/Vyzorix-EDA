// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * The schematic jobs: `sch_export_bom`, `sch_export_netlist`,
 * `sch_export_plot_*` and `sch_erc`.
 *
 * Pinned against `common/jobs/job_export_sch_*.cpp` and `job_sch_erc.cpp` at
 * tag 10.0.6: the JSON keys and their defaults, the description each job shows,
 * whether its output is a file or a directory, and the registry name the file
 * stores (`sch_export_bom`, not `bom`).
 *
 * The document-kind check is the runner's half of "a jobset is not tied to a
 * board": a schematic job handed a board run is reported, not run.
 */
import { describe, expect, it } from 'vitest';
import { JOB_EXPORT_SCH_BOM } from '@vyzorix/common/jobs/job_export_sch_bom.js';
import { JOB_EXPORT_SCH_NETLIST } from '@vyzorix/common/jobs/job_export_sch_netlist.js';
import {
  JOB_EXPORT_SCH_PLOT_DXF,
  JOB_EXPORT_SCH_PLOT_HPGL,
  JOB_EXPORT_SCH_PLOT_PDF,
  JOB_EXPORT_SCH_PLOT_PS,
  JOB_EXPORT_SCH_PLOT_SVG,
} from '@vyzorix/common/jobs/job_export_sch_plot.js';
import { JOB_SCH_ERC } from '@vyzorix/common/jobs/job_sch_erc.js';
import { JOB_REGISTRY } from '@vyzorix/common/jobs/job_registry.js';
import { parseJobset } from '@vyzorix/common/jobs/jobset.js';
import { runJobset } from '@vyzorix/common/jobs/jobset_run.js';

describe('JOB_EXPORT_SCH_BOM', () => {
  it("starts at the constructor's defaults", () => {
    const job = new JOB_EXPORT_SCH_BOM();

    expect(job.GetType()).toBe('bom');
    expect(job.GetDefaultDescription()).toBe('Generate bill of materials');
    // `JOB( "bom", false )`: one file.
    expect(job.outputPathIsDirectory).toBe(false);

    expect(job.ToJson()).toEqual({
      description: '',
      output_filename: '',
      field_delimiter: '',
      string_delimiter: '',
      ref_delimiter: '',
      ref_range_delimiter: '',
      keep_tabs: false,
      keep_line_breaks: false,
      fields_ordered: [],
      fields_labels: [],
      fields_group_by: [],
      sort_field: '',
      sort_asc: true,
      filter_string: '',
      exclude_dnp: false,
      group_symbols: true,
      bom_preset_name: '',
      bom_format_preset_name: '',
      variant_names: [],
    });
  });

  it('reads back what it writes, lists included', () => {
    const written = new JOB_EXPORT_SCH_BOM();
    written.fieldDelimiter = '|';
    written.fieldsOrdered = ['Reference', 'Value', '${QUANTITY}'];
    written.fieldsLabels = ['Reference', 'Value', 'Qty'];
    written.fieldsGroupBy = ['Value'];
    written.sortField = 'Reference';
    written.excludeDNP = true;
    written.bomPresetName = 'Grouped By Value';
    written.variantNames = ['nightly'];

    const read = new JOB_EXPORT_SCH_BOM();
    read.FromJson(written.ToJson());

    expect(read.ToJson()).toEqual(written.ToJson());
    expect(read.fieldsOrdered).toEqual(['Reference', 'Value', '${QUANTITY}']);
    expect(read.GetSelectedVariant()).toBe('nightly');
  });

  it('keeps the selected variant to one entry', () => {
    const job = new JOB_EXPORT_SCH_BOM();
    job.SetSelectedVariant('a');
    job.SetSelectedVariant('b');
    expect(job.variantNames).toEqual(['b']);
    job.SetSelectedVariant('');
    expect(job.variantNames).toEqual([]);
  });

  it('treats a key that is present but not an array as an empty list', () => {
    const job = new JOB_EXPORT_SCH_BOM();
    job.FromJson({ fields_ordered: 'Reference' });
    expect(job.fieldsOrdered).toEqual([]);
  });
});

describe('JOB_EXPORT_SCH_NETLIST', () => {
  it("starts at the constructor's defaults", () => {
    const job = new JOB_EXPORT_SCH_NETLIST();

    expect(job.GetType()).toBe('netlist');
    expect(job.format).toBe('kicad');
    expect(job.GetDefaultDescription()).toBe('Export KiCad netlist');
    expect(job.outputPathIsDirectory).toBe(false);

    expect(job.ToJson()).toEqual({
      description: '',
      output_filename: '',
      format: 'kicad',
      'spice.save_all_voltages': false,
      'spice.save_all_currents': false,
      'spice.save_all_events': false,
      'spice.save_all_dissipations': false,
      variant_names: [],
    });
  });

  it('names the format in its description', () => {
    const job = new JOB_EXPORT_SCH_NETLIST();
    job.format = 'spice';
    expect(job.GetDefaultDescription()).toBe('Export SPICE netlist');
    job.format = 'xml';
    expect(job.GetDefaultDescription()).toBe('Export XML netlist');
  });

  it('round-trips its settings', () => {
    const written = new JOB_EXPORT_SCH_NETLIST();
    written.format = 'cadstar';
    written.spiceSaveAllVoltages = true;
    written.variantNames = ['x'];

    const read = new JOB_EXPORT_SCH_NETLIST();
    read.FromJson(written.ToJson());
    expect(read.ToJson()).toEqual(written.ToJson());
  });
});

describe('JOB_EXPORT_SCH_PLOT', () => {
  it('is one job type with a format, and a directory per plot', () => {
    const pdf = new JOB_EXPORT_SCH_PLOT_PDF();
    expect(pdf.GetType()).toBe('plot');
    expect(pdf.plotFormat).toBe('pdf');
    expect(pdf.GetDefaultDescription()).toBe('Export PDF');
    // `JOB_EXPORT_SCH_PLOT_PDF( bool aOutputIsDirectory = false )`.
    expect(pdf.outputPathIsDirectory).toBe(false);

    for (const [job, format, description] of [
      [new JOB_EXPORT_SCH_PLOT_SVG(), 'svg', 'Export SVG'],
      [new JOB_EXPORT_SCH_PLOT_DXF(), 'dxf', 'Export DXF'],
      [new JOB_EXPORT_SCH_PLOT_PS(), 'post', 'Export Postscript'],
      [new JOB_EXPORT_SCH_PLOT_HPGL(), 'hpgl', 'Export HPGL'],
    ] as const) {
      expect(job.GetType()).toBe('plot');
      expect(job.plotFormat).toBe(format);
      expect(job.GetDefaultDescription()).toBe(description);
      expect(job.outputPathIsDirectory).toBe(true);
    }
  });

  it("starts at the constructor's defaults", () => {
    const job = new JOB_EXPORT_SCH_PLOT_SVG();

    expect(job.ToJson()).toEqual({
      description: '',
      output_dir: '',
      format: 'svg',
      drawing_sheet: '',
      plot_all: true,
      plot_drawing_sheet: true,
      black_and_white: false,
      show_hop_over: false,
      page_size: 'auto',
      use_background_color: true,
      min_pen_width: 847,
      pdf_property_popups: true,
      pdf_hierarchical_links: true,
      pdf_metadata: true,
      color_theme: '',
      variant_name: '',
      variant_names: [],
    });
  });

  it('lets the file override the format a subclass defaults to', () => {
    // `format` is a base parameter, so a jobset may change it.
    const job = new JOB_EXPORT_SCH_PLOT_PDF();
    job.FromJson({ format: 'dxf' });
    expect(job.plotFormat).toBe('dxf');
  });

  it('reads an omitted `format` as the base default, as upstream does', () => {
    // The base registers `format` with `m_plotFormat`'s value before the
    // subclass assigns its own, so the stored default is `pdf` for every
    // subclass. KiCad writes the key, so this only bites a hand-written file.
    const job = new JOB_EXPORT_SCH_PLOT_DXF();
    job.FromJson({});
    expect(job.plotFormat).toBe('pdf');
  });

  it('round-trips its settings', () => {
    const written = new JOB_EXPORT_SCH_PLOT_PDF();
    written.blackAndWhite = true;
    written.pageSizeSelect = 'A4';
    written.pdfMetadata = false;
    written.variantNames = ['v'];

    const read = new JOB_EXPORT_SCH_PLOT_PDF();
    read.FromJson(written.ToJson());
    expect(read.ToJson()).toEqual(written.ToJson());
  });
});

describe('JOB_SCH_ERC', () => {
  it("starts at the constructor's defaults", () => {
    const job = new JOB_SCH_ERC();

    expect(job.GetType()).toBe('erc');
    expect(job.GetDefaultDescription()).toBe('Perform ERC');
    expect(job.outputPathIsDirectory).toBe(false);

    // `RPT_SEVERITY_ERROR | RPT_SEVERITY_WARNING` = 0x20 | 0x10.
    expect(job.severity).toBe(48);

    expect(job.ToJson()).toEqual({
      description: '',
      output_filename: '',
      units: 'mm',
      severity: 48,
      format: 'report',
      fail_on_error: true,
    });
  });

  it('round-trips its settings', () => {
    const written = new JOB_SCH_ERC();
    written.units = 'mils';
    written.severity = 32;
    written.format = 'json';
    written.failOnError = false;

    const read = new JOB_SCH_ERC();
    read.FromJson(written.ToJson());
    expect(read.ToJson()).toEqual(written.ToJson());
  });
});

describe('the schematic jobs in the registry', () => {
  it('registers the REGISTER_JOB names with the schematic document', () => {
    for (const name of [
      'sch_export_bom',
      'sch_export_netlist',
      'sch_export_plot_pdf',
      'sch_export_plot_svg',
      'sch_export_plot_ps',
      'sch_export_plot_dxf',
      'sch_export_plot_hpgl',
      'sch_erc',
    ]) {
      expect(JOB_REGISTRY.GetKnownTypes()).toContain(name);
      expect(JOB_REGISTRY.GetDocumentKind(name)).toBe('schematic');
    }

    expect(JOB_REGISTRY.CreateInstance('sch_export_bom')).toBeInstanceOf(JOB_EXPORT_SCH_BOM);
    expect(JOB_REGISTRY.CreateInstance('sch_export_plot_svg')).toBeInstanceOf(
      JOB_EXPORT_SCH_PLOT_SVG,
    );
    expect(JOB_REGISTRY.CreateInstance('sch_erc')).toBeInstanceOf(JOB_SCH_ERC);
    expect(JOB_REGISTRY.GetTitle('sch_erc')).toBe('Schematic: Perform ERC');
  });

  it('marks the HPGL plot deprecated, as REGISTER_DEPRECATED_JOB does', () => {
    expect(JOB_REGISTRY.IsDeprecated('sch_export_plot_hpgl')).toBe(true);
    expect(JOB_REGISTRY.IsDeprecated('sch_export_plot_svg')).toBe(false);
  });
});

describe('the runner checks the document a job needs', () => {
  const JOBSET = JSON.stringify({
    meta: { version: 1 },
    jobs: [{ id: 'b', type: 'sch_export_bom', description: '', settings: {} }],
    outputs: [{ id: 'o', type: 'folder', only: [], output_path: '/tmp/out' }],
  });

  const executors = new Map([['bom', () => ({ ok: true, messages: [] })]]);

  it('reports a schematic job handed a board run, by name', () => {
    const { jobset } = parseJobset(JOBSET, 'x.kicad_jobset');
    const [destination] = runJobset(jobset, { executors, documentKind: 'board' });

    const job = destination!.jobs[0]!;
    expect(job.ok).toBe(false);
    expect(job.messages.join(' ')).toMatch(/needs a schematic document; this run is against a board/);
  });

  it('runs the same job against a schematic', () => {
    const { jobset } = parseJobset(JOBSET, 'x.kicad_jobset');
    const [destination] = runJobset(jobset, { executors, documentKind: 'schematic' });

    expect(destination!.jobs[0]!.ok).toBe(true);
  });
});
