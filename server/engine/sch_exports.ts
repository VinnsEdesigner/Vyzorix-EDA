// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * Schematic outputs on the server: SVG, PDF, netlist and BOM.
 *
 * ### Where the work happens
 *
 * Not here. `eeschema/exporters/sch_exports.ts` holds the four calls, and every
 * one of them delegates to a ported class that `qa/unittests/eeschema/` already
 * holds to `kicad-cli` byte for byte — `SCH_PLOTTER` for the two plots,
 * `NETLIST_EXPORTER_KICAD` for the netlist, the Symbol Fields Table's grouping
 * for the BOM. This module only decides *which documents to hand them*.
 *
 * ### The two documents a schematic session has
 *
 * A session holds a live `SCHEMATIC` and, separately, the record documents the
 * parser produced — the same pair the save path already deals with. They are not
 * interchangeable and each format wants a different one:
 *
 * | format | wants | why |
 * |---|---|---|
 * | SVG | live `SCHEMATIC` | `SCH_PLOTTER` renders the live model on a screen |
 * | PDF | record `Schematic` per sheet | `sheetsToPdf` renders through the record painter |
 * | netlist | live `SCHEMATIC` | it reads the built `CONNECTION_GRAPH` |
 * | BOM | record `Schematic` per sheet | the grouping spans sheets, and it reads fields |
 *
 * Getting that wrong is a type error rather than a wrong file, which is the
 * reason the two types are distinct in the first place. This module is where the
 * choice is made once.
 */
import { parse } from '@vyzorix/sexpr/index.js';
import { readSchematic } from '@vyzorix/eeschema/sch_io/sexpr/read-schematic.js';
import type { Schematic as RecordSchematic } from '@vyzorix/eeschema/types.js';
import {
  type BomExportOptions,
  exportSchematicBom,
  exportSchematicBomFromJob,
  exportSchematicDxf,
  exportSchematicNetlist,
  exportSchematicNetlistForFormat,
  exportSchematicPdf,
  exportSchematicPs,
  exportSchematicSvg,
  type ExportedFile,
  type SchematicPlotOptions,
} from '@vyzorix/eeschema/exporters/sch_exports.js';
import type { JOB_EXPORT_SCH_BOM } from '@vyzorix/common/jobs/job_export_sch_bom.js';
import type { SchematicSession } from './schematic.js';

/** What one export produced. */
export interface SchematicExportOutput {
  files: ExportedFile[];
  /** Things the export could not do, in words a caller can act on. */
  notices: { severity: 'info' | 'warning' | 'error'; message: string }[];
}

/** The plot options a caller may set, as a JSON object on the wire. */
export type SchematicExportOptions = SchematicPlotOptions & {
  /** Group the BOM by these fields instead of Value + Footprint. */
  bomGroupBy?: string[];
  /** Include Do Not Populate parts as flagged rows. */
  bomIncludeDnp?: boolean;
};

/**
 * Every sheet's record document, in page order.
 *
 * For a flat schematic this is the root file; for a hierarchy the session's
 * `files` map holds every sheet the caller supplied, and each is parsed the same
 * way the loader parsed it. A sheet that fails to parse is reported rather than
 * silently dropped, because a BOM missing a sheet is worse than one that says so.
 */
function recordDocs(
  aSession: SchematicSession,
  aNotices: SchematicExportOutput['notices'],
  aRootOnly = false,
): RecordSchematic[] {
  const docs: RecordSchematic[] = [];

  for (const [name, text] of aSession.files) {
    // `m_plotAll: false` plots the current sheet; on the server that is the root.
    if (aRootOnly && name !== aSession.fileName) continue;

    try {
      docs.push(readSchematic(parse(text)));
    } catch (e) {
      aNotices.push({
        severity: 'warning',
        message: `sheet ${name} did not parse and is not in the output: ${
          e instanceof Error ? e.message : String(e)
        }`,
      });
    }
  }

  return docs;
}

/** A file name without its directories or extension. */
function stemOf(aPath: string): string {
  return (aPath.split('/').pop() ?? aPath).replace(/\.[^.]+$/, '');
}

/**
 * SVG: one file per sheet, named `<stem>.svg` for a flat sheet and
 * `<stem>-<page>.svg` for a hierarchy so the sheets cannot collide.
 */
export function schematicSvgOutput(
  aSession: SchematicSession,
  aOpts: SchematicExportOptions = {},
): SchematicExportOutput {
  return exportSchematicSvg(aSession.schematic, stemOf(aSession.fileName), aOpts);
}

/** PDF: one document, a page per sheet, as `kicad-cli sch export pdf`. */
export function schematicPdfOutput(
  aSession: SchematicSession,
  aOpts: SchematicExportOptions = {},
): SchematicExportOutput {
  const notices: SchematicExportOutput['notices'] = [];
  const docs = recordDocs(aSession, notices);

  if (docs.length === 0) {
    return {
      files: [],
      notices: [
        ...notices,
        { severity: 'error' as const, message: 'no sheet could be read, so there is no PDF' },
      ],
    };
  }

  const out = exportSchematicPdf(docs, stemOf(aSession.fileName), aOpts);
  return { files: out.files, notices: [...notices, ...out.notices] };
}

/**
 * The KiCad s-expression netlist, as `kicad-cli sch export netlist`.
 *
 * The session's files go along so the `(libraries …)` section can name each
 * library's URI — a `sym-lib-table` is part of the project the caller supplied,
 * and the CLI reads it from beside the schematic. Without them the section is
 * empty, which is the honest answer to "no library table was given".
 */
export function schematicNetlistOutput(aSession: SchematicSession): SchematicExportOutput {
  const files = [...aSession.files].map(([name, text]) => ({ name, text }));
  return exportSchematicNetlist(aSession.schematic, stemOf(aSession.fileName), files);
}

/**
 * The BOM as CSV.
 *
 * Reads the **live** schematic, like the netlist: `FIELDS_EDITOR_GRID_DATA_MODEL`
 * takes a `SCH_REFERENCE_LIST` gathered from `SCHEMATIC::Hierarchy()`, which is
 * the live sheet tree with its instances annotated. The record documents would
 * need that tree rebuilt by hand, and this is the tree the editor's own Symbol
 * Fields Table uses.
 */
export function schematicBomOutput(
  aSession: SchematicSession,
  aOpts: SchematicExportOptions = {},
): SchematicExportOutput {
  const bom: BomExportOptions = {
    groupBy: aOpts.bomGroupBy ?? [],
    includeDnp: aOpts.bomIncludeDnp ?? false,
  };

  return exportSchematicBom(aSession.schematic, stemOf(aSession.fileName), bom);
}

/**
 * A plot in the job's format, over the document that format wants.
 *
 * The live/record split is the table in this file's header: SVG plots the live
 * `SCHEMATIC` through `SCH_PLOTTER`, while PDF, DXF and PostScript render the
 * record documents through the record painter. `plotAll: false` narrows the
 * record side to the root sheet, which is the server's "current page".
 */
export function schematicPlotOutput(
  aSession: SchematicSession,
  aFormat: 'pdf' | 'svg' | 'dxf' | 'post',
  aOpts: SchematicPlotOptions = {},
): SchematicExportOutput {
  const stem = stemOf(aSession.fileName);

  if (aFormat === 'svg') {
    return exportSchematicSvg(aSession.schematic, stem, aOpts);
  }

  const notices: SchematicExportOutput['notices'] = [];
  const docs = recordDocs(aSession, notices, aOpts.plotAll === false);

  if (docs.length === 0) {
    return {
      files: [],
      notices: [...notices, { severity: 'error' as const, message: 'no sheet could be read, so there is no plot' }],
    };
  }

  const out =
    aFormat === 'pdf'
      ? exportSchematicPdf(docs, stem, aOpts)
      : aFormat === 'dxf'
        ? exportSchematicDxf(docs, stem, aOpts)
        : exportSchematicPs(docs, stem, aOpts);

  return { files: out.files, notices: [...notices, ...out.notices] };
}

/** A netlist in the job's format, over the live schematic. */
export function schematicNetlistFormatOutput(
  aSession: SchematicSession,
  aFormat: string,
): SchematicExportOutput {
  const files = [...aSession.files].map(([name, text]) => ({ name, text }));
  return exportSchematicNetlistForFormat(
    aSession.schematic,
    stemOf(aSession.fileName),
    aFormat,
    files,
  );
}

/** The BOM as the job's own settings describe it. */
export function schematicBomJobOutput(
  aSession: SchematicSession,
  aJob: JOB_EXPORT_SCH_BOM,
  aVariant?: string,
): SchematicExportOutput {
  return exportSchematicBomFromJob(aSession.schematic, stemOf(aSession.fileName), aJob, aVariant);
}
