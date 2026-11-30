// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * The per-type settings controls: the enum values a form offers, from the same
 * serialise tables each job writes.
 */
import { describe, expect, it } from 'vitest';
import { jobFieldSpec } from '../job_field_specs.js';

const values = (aType: string, aPath: string): unknown[] =>
  (jobFieldSpec(aType, aPath)?.choices ?? []).map((c) => c.value);

describe('jobFieldSpec', () => {
  it('knows the position job\'s side, units and format', () => {
    expect(values('pcb_export_pos', 'side')).toEqual(['front', 'back', 'both']);
    expect(values('pcb_export_pos', 'units')).toEqual(['in', 'mm']);
    // The format is the enum index; the labels are its names.
    expect(values('pcb_export_pos', 'format')).toEqual([0, 1, 2]);
    expect(jobFieldSpec('pcb_export_pos', 'format')?.choices?.[2]?.label).toBe('GERBER');
  });

  it('knows the netlist and schematic plot formats', () => {
    expect(values('sch_export_netlist', 'format')).toContain('kicad');
    expect(values('sch_export_netlist', 'format')).toContain('spicemodel');
    expect(values('sch_export_plot_pdf', 'format')).toEqual(['pdf', 'svg', 'post', 'dxf', 'hpgl']);
    expect(values('sch_export_plot_pdf', 'page_size')).toEqual(['auto', 'A4', 'A']);
  });

  it('knows the ERC and drill enums', () => {
    expect(values('sch_erc', 'format')).toEqual(['report', 'json']);
    expect(values('pcb_export_drill', 'format')).toEqual(['excellon', 'gerber']);
  });

  it('is undefined for a free value, so the form falls back to its type', () => {
    expect(jobFieldSpec('pcb_export_pos', 'variant')).toBeUndefined();
    expect(jobFieldSpec('not_a_type', 'side')).toBeUndefined();
  });
});
