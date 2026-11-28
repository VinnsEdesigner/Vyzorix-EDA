// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * The four schematic outputs `kicad-cli sch export` writes, on a server.
 *
 * Counterparts:
 * - `eeschema/sch_plotter.cpp` (`SCH_PLOTTER`) for SVG and PDF,
 * - `eeschema/netlist_exporters/` for the netlist,
 * - `eeschema/dialogs/dialog_symbol_fields_table.cpp` for the BOM.
 *
 * All four already exist and are held to `kicad-cli` byte for byte by the tests
 * under `qa/unittests/eeschema/`. What was missing is this seam: the plotter
 * and the exporters expect a live `SCHEMATIC` with a built connection graph,
 * which is exactly what a server session holds, but nothing on the server ever
 * called them and the engine's `StartExport`/`GetExportResult` RPCs were stubs.
 *
 * ### Why the outputs differ in shape
 *
 * SVG is **one file per sheet**. PDF is **one file for the whole hierarchy**,
 * because PDF has pages and a twelve-sheet design should be one document you can
 * send. Netlist and BOM are one file each, and neither cares how many sheets
 * there are — the netlist because the connection graph already spans them, the
 * BOM because it groups symbols *across* sheets (that is the point of grouping).
 *
 * ### What this module is not
 *
 * It is not a second implementation of anything. Every function here is a call
 * into the ported classes with a reader-friendly option bag in front of it. That
 * matters: the editor's own dialogs call the same `SCH_PLOTTER`, so a plot from
 * the server and a plot from the app cannot drift apart.
 */
import { COLOR_SETTINGS } from '@vyzorix/common/settings/color_settings.js';
import { KICAD_FONT_NAME } from '@vyzorix/common/font/font.js';
import { PLOT_FORMAT } from '@vyzorix/common/plotters/plotter.js';
import type { SCH_SHEET_PATH } from '../sch_sheet_path.js';
import type { SCHEMATIC } from '../schematic.js';
import { SCH_PLOT_OPTS, SCH_PLOTTER, type PdfPlotSheet, sheetsToPdf } from '../sch_plotter.js';
import { KICAD_DEFAULT, SCH_RENDER_SETTINGS, type Theme } from '../sch_render_settings.js';
import { SCH_SCREENS } from '../sch_screen.js';
import type { RawFile } from '@vyzorix/common';
import { symbolLibraryUri } from '../cross-probing.js';
import { NETLIST_EXPORTER_KICAD } from '../netlist_exporters/netlist_exporter_kicad.js';
import { GNL_ALL, GNL_T } from '../netlist_exporters/netlist_exporter_xml.js';
import { GetGeneratedFieldDisplayName } from '@vyzorix/common/common.js';
import type { BOM_FIELD, BOM_PRESET } from '@vyzorix/common/settings/bom_settings.js';
import {
  GetCanonicalFieldName,
  GetDefaultFieldName,
  MANDATORY_FIELDS,
} from '@vyzorix/common/template_fieldnames.js';
import { FIELDS_EDITOR_GRID_DATA_MODEL } from '../fields_data_model.js';
import { SCH_REFERENCE_LIST } from '../sch_reference_list.js';
import { SYMBOL_FILTER } from '../sch_sheet_path.js';

/**
 * The **record** schematic document — the parser's `Schematic` from `types.ts`,
 * not the live `SCHEMATIC` class. The two are different object graphs in this
 * codebase and each format wants a different one: live for the netlist and the
 * SVG plot, record for the PDF and the BOM.
 */
type RecordSchematic = import('../types.js').Schematic;

/** One produced file: a name and its bytes. */
export interface ExportedFile {
  name: string;
  bytes: Uint8Array;
}

/** A plot the server could not make, named plainly. */
export interface ExportNotice {
  severity: 'info' | 'warning' | 'error';
  message: string;
}

export interface SchematicExportResult {
  files: ExportedFile[];
  notices: ExportNotice[];
}

/**
 * The `COLOR_SETTINGS` a *live* plot colours from.
 *
 * There are two theme shapes in this package and they are not interchangeable:
 * `SCH_RENDER_SETTINGS::LoadColors` wants the shared `COLOR_SETTINGS` (layer id
 * to colour), while the record painter's `renderSchematic` wants the projected
 * `Theme` (CSS strings). A live plot uses the first; the PDF path, which renders
 * through the record painter, uses `KICAD_DEFAULT` for the second.
 */
export function defaultPlotTheme(): COLOR_SETTINGS {
  const theme = COLOR_SETTINGS.CreateBuiltinColorSettings().find(
    (c) => c.GetFilename() === COLOR_SETTINGS.COLOR_BUILTIN_DEFAULT,
  );

  if (!theme) throw new Error('the built-in default colour theme is missing');
  return theme;
}

/**
 * `EESCHEMA_JOBS_HANDLER::InitRenderSettings`: the settings a `kicad-cli` plot
 * uses, which is what makes a server plot match a CLI plot.
 *
 * Hidden pins and fields are off, the schematic's own ratios win over the
 * renderer's defaults, and the minimum pen width is the job default — "hairline
 * @ 300 dpi", the value `kicad-cli` passes. Caches are cleared first because a
 * screen that was rendered on another thread carries stale glyph metrics.
 */
export function plotRenderSettings(aSch: SCHEMATIC, aTheme: COLOR_SETTINGS): SCH_RENDER_SETTINGS {
  const rs = new SCH_RENDER_SETTINGS();
  rs.LoadColors(aTheme);
  rs.m_ShowHiddenPins = false;
  rs.m_ShowHiddenFields = false;
  rs.m_ShowPinAltIcons = false;

  const settings = aSch.Settings();
  rs.SetDefaultPenWidth(settings.m_DefaultLineWidth);
  rs.m_LabelSizeRatio = settings.m_LabelSizeRatio;
  rs.m_TextOffsetRatio = settings.m_TextOffsetRatio;
  rs.m_PinSymbolSize = settings.m_PinSymbolSize;
  rs.SetDashLengthRatio(settings.m_DashedLineDashRatio);
  rs.SetGapLengthRatio(settings.m_DashedLineGapRatio);

  rs.SetDefaultFont(KICAD_FONT_NAME);
  rs.SetMinPenWidth(847);

  const screens = new SCH_SCREENS(aSch.Root());

  for (let i = 0; i < screens.GetCount(); i++) {
    for (const item of screens.GetScreen(i)?.Items() ?? []) item.ClearCaches();
  }

  return rs;
}

/** Options a caller can vary, in the words a caller would use. */
export interface SchematicPlotOptions {
  /** Colour (false = black and white). */
  color?: boolean;
  /** The page border and title block. */
  drawingSheet?: boolean;
  /** Fill the page with the theme background. */
  background?: boolean;
  /** Draw hop-over arcs where wires cross. */
  hopOver?: boolean;
  /** Scale the sheet onto A4 or A instead of its own page. */
  pageSize?: 'auto' | 'A4' | 'A';
  /** PDF document properties from the AUTHOR / SUBJECT text variables. */
  metadata?: boolean;
}

/** `SCH_PLOT_OPTS` from the caller's bag; every unset field keeps KiCad's default. */
export function plotOptsFrom(aOpts: SchematicPlotOptions = {}): SCH_PLOT_OPTS {
  const opts = new SCH_PLOT_OPTS();

  if (aOpts.color !== undefined) opts.m_blackAndWhite = !aOpts.color;
  if (aOpts.drawingSheet !== undefined) opts.m_plotDrawingSheet = aOpts.drawingSheet;
  if (aOpts.background !== undefined) opts.m_useBackgroundColor = aOpts.background;
  if (aOpts.hopOver !== undefined) opts.m_plotHopOver = aOpts.hopOver;
  if (aOpts.metadata !== undefined) opts.m_PDFMetadata = aOpts.metadata;

  // `SCH_PLOT_OPTS::m_pageSizeSelect` is a number upstream (0 = schematic size,
  // 1 = A4, 2 = A); the renderer takes the name.
  opts.m_pageSizeSelect = aOpts.pageSize === 'A4' ? 1 : aOpts.pageSize === 'A' ? 2 : 0;

  return opts;
}

/** The utf-8 bytes of a text output. */
const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);

/** A file name without its directories or extension. */
function stemOf(aPath: string): string {
  return (aPath.split('/').pop() ?? aPath).replace(/\.[^.]+$/, '');
}

/**
 * The sheets to plot for a PDF, in page order.
 *
 * `PdfPlotSheet.sch` is the **record** `Schematic` — the document model the
 * record painter renders — while `SCH_PLOTTER` takes the live `SCHEMATIC`. A
 * server session holds both (live is what ERC and the netlist read; record is
 * what an edit mutates and a save writes) and the PDF path is the one place
 * that needs the record side.
 */
function pdfSheets(aDocs: readonly RecordSchematic[], aOpts: SchematicPlotOptions): PdfPlotSheet[] {
  const base = plotOptsFrom(aOpts);
  const count = aDocs.length;

  return aDocs.map((doc, i) => ({
    sch: doc,
    // No cross-sheet outline: a record document carries no SCH_SHEET_PATH, and
    // a wrong parent link is a worse document than none.
    parent: undefined,
    opts: {
      color: base.m_blackAndWhite === false,
      drawingSheet: base.m_plotDrawingSheet,
      background: base.m_useBackgroundColor,
      pageSizeSelect: aOpts.pageSize,
      pageNumber: String(i + 1),
      sheetNumber: i + 1,
      sheetCount: count,
      // The record document's own sheet name, which is what a title block reads.
      sheetName: (doc as { sheetName?: string }).sheetName ?? '',
      sheetPath: '',
      pdfMetadata: aOpts.metadata ? {} : undefined,
    },
  }));
}

/**
 * SVG, one file per sheet, as `kicad-cli sch export svg` writes it.
 *
 * Goes through `SCH_PLOTTER::Plot( PLOT_FORMAT.SVG, … )` rather than calling
 * `sheetToSvg` directly, because that is the path the byte-for-byte test
 * exercises; a second route to the same plotter could disagree with it.
 */
export function exportSchematicSvg(
  aSch: SCHEMATIC,
  aFileName: string,
  aOpts: SchematicPlotOptions = {},
): SchematicExportResult {
  const list = aSch.BuildSheetListSortedByPageNumbers();

  // A single-sheet schematic gets "name.svg"; a hierarchy gets "name-<page>.svg"
  // so the sheets cannot overwrite each other in one directory.
  const multi = list.length > 1;

  const files: ExportedFile[] = [];
  const notices: ExportNotice[] = [];

  for (const path of list) {
    const opts = plotOptsFrom(aOpts);
    opts.m_plotAll = false;
    opts.m_pageSizeSelect = aOpts.pageSize === 'A4' ? 1 : aOpts.pageSize === 'A' ? 2 : 0;

    const page = path.GetPageNumber() || '1';
    const suffix = multi ? `-${page}` : '';

    aSch.SetCurrentSheet(path);

    const plotter = new SCH_PLOTTER(aSch);
    try {
      plotter.Plot(PLOT_FORMAT.SVG, opts, plotRenderSettings(aSch, defaultPlotTheme()));
    } catch (e) {
      notices.push({
        severity: 'warning',
        message: `sheet ${page} did not plot: ${e instanceof Error ? e.message : String(e)}`,
      });
      continue;
    }

    for (const out of plotter.m_outputs) {
      const name = out.fileName.replace(/\.svg$/, `${suffix}.svg`);
      files.push({ name, bytes: bytesOf(out.text) });
    }
  }

  return { files, notices };
}

/** PDF, one document with a page per sheet, as `kicad-cli sch export pdf`. */
export function exportSchematicPdf(
  aDocs: readonly RecordSchematic[],
  aFileName: string,
  aOpts: SchematicPlotOptions = {},
): SchematicExportResult {
  const sheets = pdfSheets(aDocs, aOpts);

  if (sheets.length === 0) {
    return {
      files: [],
      notices: [{ severity: 'warning', message: 'the schematic has no sheets to plot' }],
    };
  }

  const bytes = sheetsToPdf(sheets, KICAD_DEFAULT, aOpts.metadata ? {} : undefined);

  if (bytes.length === 0) {
    return {
      files: [],
      notices: [{ severity: 'error', message: 'the PDF plotter produced no output' }],
    };
  }

  return { files: [{ name: `${stemOf(aFileName)}.pdf`, bytes }], notices: [] };
}

/**
 * The KiCad s-expression netlist, `kicad-cli sch export netlist --format kicadsexpr`.
 *
 * `NETLIST_EXPORTER_KICAD` over the session's `CONNECTION_GRAPH`, which the
 * loader already built — the same exporter the Update PCB path uses, so what a
 * caller reads here is what pcbnew would read back.
 */
export function exportSchematicNetlist(
  aSch: SCHEMATIC,
  aFileName: string,
  aFiles?: readonly RawFile[],
): SchematicExportResult {
  const exporter = new NETLIST_EXPORTER_KICAD(aSch);

  // The `(libraries …)` section names each symbol library's URI. Without a
  // resolver the section is written empty, which is a real difference from
  // `kicad-cli`: the oracle's golden lists `complex_hierarchy_schlib` because the
  // CLI had the project's `sym-lib-table` beside it. A caller that has the
  // project's files passes them and gets the section; one that does not gets an
  // empty list rather than a guessed path.
  if (aFiles) exporter.m_libraryUri = symbolLibraryUri(aFiles);

  const text = exporter.Format(GNL_ALL | GNL_T.GNL_OPT_KICAD);

  return { files: [{ name: `${stemOf(aFileName)}.net`, bytes: bytesOf(text) }], notices: [] };
}

/**
 * The BOM as CSV, as `kicad-cli sch export bom` writes it.
 *
 * Goes through `FIELDS_EDITOR_GRID_DATA_MODEL`, which is the class the Symbol
 * Fields Table and the CLI job share — not a grouping written here. That matters
 * for correctness as well as fidelity: `qa/unittests/eeschema/fields_data_model.test.ts`
 * holds this exact path to `kicad-cli` byte for byte on three presets
 * (`complex_hierarchy_default/grouped/all.csv`), including reference-range
 * collapsing ("C1-C3") and the generated QTY/DNP columns. A second grouping
 * implementation would be a second opinion about what a BOM line is.
 *
 * `aGroupBy` empty means the CLI's default *ungrouped* layout — one line per
 * symbol with its own reference — while naming fields groups them, which is the
 * "Grouped By Value" preset.
 */
export interface BomExportOptions {
  /** Fields to group by. Empty = the CLI default (one line per symbol). */
  groupBy?: readonly string[];
  /** Include Do Not Populate parts. */
  includeDnp?: boolean;
  /** Include symbols marked "exclude from BOM". */
  includeExcludedFromBom?: boolean;
  /** Sort field; `Reference` by default. */
  sortField?: string;
}

export function exportSchematicBom(
  aSch: SCHEMATIC,
  aFileName: string,
  aOpts: BomExportOptions = {},
): SchematicExportResult {
  const referenceList = new SCH_REFERENCE_LIST();
  aSch.Hierarchy().GetSymbols(referenceList, SYMBOL_FILTER.SYMBOL_FILTER_NON_POWER, false);

  const dataModel = new FIELDS_EDITOR_GRID_DATA_MODEL(referenceList, null);

  for (const fieldId of MANDATORY_FIELDS) {
    dataModel.AddColumn(GetCanonicalFieldName(fieldId), GetDefaultFieldName(fieldId, true), false);
  }

  const generated = [
    FIELDS_EDITOR_GRID_DATA_MODEL.QUANTITY_VARIABLE,
    FIELDS_EDITOR_GRID_DATA_MODEL.ITEM_NUMBER_VARIABLE,
    '${DNP}',
    '${EXCLUDE_FROM_BOM}',
    '${EXCLUDE_FROM_BOARD}',
    '${EXCLUDE_FROM_SIM}',
  ];

  for (const name of generated) {
    dataModel.AddColumn(name, GetGeneratedFieldDisplayName(name), false);
  }

  // User fields, then the project's template field names, as the dialog adds them.
  const userFieldNames = new Set<string>();

  for (let i = 0; i < referenceList.GetCount(); ++i) {
    for (const field of referenceList.GetItem(i).GetSymbol()?.GetFields() ?? []) {
      if (!field.IsMandatory() && !field.IsPrivate()) userFieldNames.add(field.GetName());
    }
  }

  for (const name of [...userFieldNames].sort()) {
    dataModel.AddColumn(name, GetGeneratedFieldDisplayName(name), true);
  }

  for (const t of aSch.Settings().m_TemplateFieldNames.GetTemplateFieldNames()) {
    if (!userFieldNames.has(t.m_Name)) {
      dataModel.AddColumn(t.m_Name, GetGeneratedFieldDisplayName(t.m_Name), false);
    }
  }

  // The CLI's default columns: Refs, Value, Footprint, Qty, DNP.
  const requested: { field: string; label: string; groupBy: boolean }[] = [
    { field: 'Reference', label: 'Refs', groupBy: false },
    { field: 'Value', label: 'Value', groupBy: false },
    { field: 'Footprint', label: 'Footprint', groupBy: false },
    { field: FIELDS_EDITOR_GRID_DATA_MODEL.QUANTITY_VARIABLE, label: 'Qty', groupBy: false },
    { field: '${DNP}', label: 'DNP', groupBy: false },
  ];

  const groupBy = aOpts.groupBy ?? [];
  const fieldsOrdered: BOM_FIELD[] = requested.map((r) => ({
    name: r.field,
    label: r.label,
    show: true,
    groupBy: groupBy.includes(r.field),
  }));

  const preset: BOM_PRESET = {
    name: '',
    fieldsOrdered,
    sortField: aOpts.sortField ?? 'Reference',
    sortAsc: true,
    filterString: '',
    groupSymbols: true,
    excludeDNP: !(aOpts.includeDnp ?? false),
    includeExcludedFromBOM: aOpts.includeExcludedFromBom ?? false,
  };

  dataModel.SetVariantNames(['']);
  dataModel.SetCurrentVariant('');
  dataModel.UpdateReferences(dataModel.GetReferenceList());
  dataModel.ApplyBomPreset(preset);

  const text = dataModel.Export({
    name: '',
    fieldDelimiter: ',',
    stringDelimiter: '"',
    refDelimiter: ',',
    refRangeDelimiter: '-',
    keepTabs: false,
    keepLineBreaks: false,
  });

  return {
    files: [{ name: `${stemOf(aFileName)}.csv`, bytes: bytesOf(text) }],
    notices:
      referenceList.GetCount() === 0
        ? [{ severity: 'warning', message: 'the BOM is empty: the schematic has no symbols' }]
        : [],
  };
}
