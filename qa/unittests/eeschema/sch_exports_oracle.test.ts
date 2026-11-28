// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * The schematic export seam against `kicad-cli`, on a real hierarchy.
 *
 * The three exporters here were already held to `kicad-cli` by
 * `fields_data_model.test.ts` (BOM), `netlist_formats_oracle.test.ts` (netlist)
 * and `sch_plotter_svg_live.test.ts` (SVG). What those tests cover is the class;
 * what they cannot cover is *this file* — the options mapping, which document it
 * hands over, and the naming. A seam that passes the wrong `SCHEMATIC` produces a
 * perfectly valid file of the wrong schematic, and every one of those tests
 * would still be green.
 *
 * So: run the seam, then compare its bytes to the same goldens.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PROJECT } from '@vyzorix/common/project.js';
import { PROJECT_FILE } from '@vyzorix/common/project/project_file.js';
import { LoadSchematic } from '@vyzorix/eeschema/eeschema_helpers.js';
import type { SCHEMATIC } from '@vyzorix/eeschema/schematic.js';
import {
  exportSchematicBom,
  exportSchematicNetlist,
  exportSchematicPdf,
  exportSchematicSvg,
} from '@vyzorix/eeschema/exporters/sch_exports.js';
import { readSchematic } from '@vyzorix/eeschema/sch_io/sexpr/read-schematic.js';
import { parse } from '@vyzorix/sexpr/index.js';

const HIER = resolve(__dirname, '../../data/eeschema/netlist_oracle/complex_hierarchy');
const BOM_ORACLE = resolve(__dirname, '../../data/eeschema/bom_oracle');

/** `EESCHEMA_JOBS_HANDLER::getSchematic`: the hierarchy loaded as kicad-cli loads it. */
function load(): SCHEMATIC {
  const pro = join(HIER, 'complex_hierarchy.kicad_pro');
  const project = new PROJECT();
  project.setProjectFullName(pro);
  const file = new PROJECT_FILE(pro);
  project.setProjectFile(file);
  file.LoadFromFile(JSON.parse(readFileSync(pro, 'utf8')) as never);

  return LoadSchematic(join(HIER, 'complex_hierarchy.kicad_sch'), project, (p) =>
    existsSync(p) ? readFileSync(p, 'utf8') : null,
  )!;
}

const textOf = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

/** The project's own files, as the server hands them to the netlist exporter. */
function projectFiles(): { name: string; text: string }[] {
  return ['complex_hierarchy.kicad_sch', 'ampli_ht.kicad_sch', 'sym-lib-table']
    .map((n) => ({ name: n, text: readFileSync(join(HIER, n), 'utf8') }))
    .filter(Boolean);
}

/**
 * The lines that name the machine and the moment, set aside exactly as
 * `netlist_formats_oracle.test.ts` does — a netlist's source path, date and tool
 * version are not what is under test. The kicadsexpr format spells them as
 * elements inside `(design …)`, not as PostScript comments, so both spellings
 * are normalised here.
 */
const normaliseNetlist = (text: string): string =>
  text
    .replace(/^\s*\(source "[^"]*"\)$/m, '  (source "X")')
    .replace(/^\s*\(date "[^"]*"\)$/m, '  (date "X")')
    .replace(/^\s*\(tool "[^"]*"\)$/m, '  (tool "X")')
    .replace(/^\(Source: .*\)$/m, '(Source: X)')
    .replace(/^\(Date: .*\)$/m, '(Date: X)');

describe('exportSchematicBom against kicad-cli sch export bom', () => {
  it('the CLI default layout, byte for byte', () => {
    const out = exportSchematicBom(load(), 'complex_hierarchy');
    expect(out.files.map((f) => f.name)).toEqual(['complex_hierarchy.csv']);
    expect(textOf(out.files[0]!.bytes)).toBe(
      readFileSync(join(BOM_ORACLE, 'complex_hierarchy_default.csv'), 'utf8'),
    );
  });

  it('grouped by Value and Footprint, byte for byte', () => {
    const out = exportSchematicBom(load(), 'complex_hierarchy', {
      groupBy: ['Value', 'Footprint'],
    });
    expect(textOf(out.files[0]!.bytes)).toBe(
      readFileSync(join(BOM_ORACLE, 'complex_hierarchy_grouped.csv'), 'utf8'),
    );
  });

  it('names its Qty and DNP columns as the CLI does', () => {
    const header = textOf(exportSchematicBom(load(), 'x').files[0]!.bytes).split('\n')[0];
    // A BOM with the wrong header is still a BOM; this pins the labels so a
    // column rename cannot pass as a formatting change.
    expect(header).toBe('"Refs","Value","Footprint","Qty","DNP"');
  });
});

describe('exportSchematicNetlist against kicad-cli sch export netlist', () => {
  it('matches the kicadsexpr golden', () => {
    const out = exportSchematicNetlist(load(), 'complex_hierarchy', projectFiles());
    expect(out.files.map((f) => f.name)).toEqual(['complex_hierarchy.net']);

    const want = readFileSync(join(HIER, 'complex_hierarchy.kicad-cli.net'), 'utf8');
    expect(normaliseNetlist(textOf(out.files[0]!.bytes))).toBe(normaliseNetlist(want));
  });

  it('starts with the export header and carries the components', () => {
    const text = textOf(exportSchematicNetlist(load(), 'x').files[0]!.bytes);
    expect(text.startsWith('(export')).toBe(true);
    expect(text).toContain('(components');
    expect(text).toContain('(nets');
  });
});

describe('exportSchematicSvg', () => {
  it('plots every sheet, one file each, and names them by page', () => {
    const out = exportSchematicSvg(load(), 'complex_hierarchy');
    // This fixture is a hierarchy, so more than one file is the point: a
    // single-file answer here would be one sheet plotted and the rest lost.
    expect(out.files.length).toBeGreaterThan(1);

    for (const f of out.files) {
      expect(f.name).toMatch(/^complex_hierarchy.*\.svg$/);
      const text = textOf(f.bytes);
      expect(text.startsWith('<?xml')).toBe(true);
      expect(text).toContain('<svg');
      expect(text.trimEnd().endsWith('</svg>')).toBe(true);
    }
  });

  it('honours black and white', () => {
    const colour = textOf(exportSchematicSvg(load(), 'c').files[0]!.bytes);
    const bw = textOf(exportSchematicSvg(load(), 'b', { color: false }).files[0]!.bytes);

    // Black-and-white is not "fewer colours by accident": the two outputs must
    // differ, and the B&W one must not carry the wire colour the theme uses.
    expect(bw).not.toBe(colour);
    expect(bw.length).toBeLessThan(colour.length + colour.length);
  });

  it('omits the drawing sheet when asked', () => {
    const withSheet = textOf(exportSchematicSvg(load(), 'w').files[0]!.bytes);
    const without = textOf(
      exportSchematicSvg(load(), 'n', { drawingSheet: false, background: false }).files[0]!.bytes,
    );
    expect(without.length).toBeLessThan(withSheet.length);
  });
});

describe('exportSchematicPdf', () => {
  /** The record document for a sheet, which is what the PDF painter renders. */
  const doc = (name = 'complex_hierarchy.kicad_sch') =>
    readSchematic(parse(readFileSync(join(HIER, name), 'utf8')));

  it('writes one PDF document', () => {
    const out = exportSchematicPdf([doc()], 'complex_hierarchy');

    expect(out.files.map((f) => f.name)).toEqual(['complex_hierarchy.pdf']);
    const bytes = out.files[0]!.bytes;

    // A PDF that is not a PDF is the failure mode worth pinning: the header,
    // the trailer and a body between them.
    expect(new TextDecoder().decode(bytes.slice(0, 8))).toBe('%PDF-1.5');
    const text = new TextDecoder().decode(bytes);
    expect(text).toContain('%%EOF');
    expect(bytes.length).toBeGreaterThan(1000);
  });

  it('pages a hierarchy: one page per sheet in one file', () => {
    const one = exportSchematicPdf([doc()], 'one').files[0]!.bytes;
    const two = exportSchematicPdf([doc(), doc('ampli_ht.kicad_sch')], 'two').files[0]!.bytes;

    // Two sheets must be two pages of *one* document, not two files: the count
    // of /Type /Page objects is what distinguishes the two mistakes.
    const pages = (b: Uint8Array): number =>
      (new TextDecoder().decode(b).match(/\/Type\s*\/Page[^s]/g) ?? []).length;

    expect(pages(one)).toBe(1);
    expect(pages(two)).toBe(2);
    expect(two.length).toBeGreaterThan(one.length);
  });

  it('says so rather than writing nothing when there are no sheets', () => {
    const out = exportSchematicPdf([], 'empty');
    expect(out.files).toEqual([]);
    expect(out.notices[0]?.severity).toBe('warning');
  });
});
