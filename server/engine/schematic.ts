// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * A schematic, loaded and checked with no window.
 *
 * ### What this is for
 *
 * The engine served boards only. A schematic is a different document with a
 * different everything -- sheets, symbols, connectivity through a connection
 * graph, ERC -- and it needed its own session. This is that session: load a
 * root `.kicad_sch`, keep it, serialize it back, run ERC over it.
 *
 * ### Why it reuses the editor's own helpers
 *
 * `LoadSchematic` is the same path `eeschema` takes from the command line:
 * `SCH_IO_KICAD_SEXPR` into a `SCHEMATIC` with default screens, then the root
 * sheet named from the project's own `top_level_sheets`. `schErcLines` is the
 * same `ERC_TESTER` run the editor's AI bridge calls. Neither is a second
 * implementation -- a server that reimplemented either would disagree with the
 * editor about the same file, which is the one thing this codebase works hardest
 * to avoid.
 *
 * ### Why connectivity is off by default
 *
 * `LoadSchematic`'s fourth argument builds the connection graph, which is the
 * expensive part of a load. A caller that only wants the text back -- read,
 * inspect, echo -- should not pay for it; ERC turns it on because ERC is
 * nothing but connectivity.
 */

import { PROJECT } from '@vyzorix/common/project.js';
import { SCH_IO_KICAD_SEXPR } from '@vyzorix/eeschema/sch_io/kicad_sexpr/sch_io_kicad_sexpr.js';
import { SCHEMATIC } from '@vyzorix/eeschema/schematic.js';
import { SCH_CLEANUP_FLAGS } from '@vyzorix/eeschema/schematic.js';
import { PROJECT_FILE } from '@vyzorix/common/project/project_file.js';

import { schErcLines, type SchErcLine } from '@vyzorix/eeschema/sch_script_api.js';
import { SCH_SCREENS } from '@vyzorix/eeschema/sch_screen.js';

/** One loaded schematic. */
export interface SchematicSession {
  schematic: SCHEMATIC;
  fileName: string;
  /** Every sheet in the hierarchy, by file name, as the loader read them. */
  files: Map<string, string>;
}

/**
 * Load a root schematic from text.
 *
 * `aFiles` is the whole project: the root sheet plus every sheet it includes,
 * keyed by file name. The loader resolves children through it, so a hierarchy
 * loads in one call rather than one round trip per sheet.
 */
export function loadSchematic(
  aRootName: string,
  aFiles: ReadonlyMap<string, string>,
): SchematicSession {
  // A directory, not a bare name: `PROJECT::GetProjectPath` answers '' for a
  // name with no separator, and the schematic loader needs a path to resolve
  // `${KIPRJMOD}` and its sibling sheets against. A virtual root keeps the
  // caller's own paths untouched -- nothing here reads the disk.
  const project = new PROJECT();
  const projectPath = `/project/${aRootName.replace(/^.*\//, '')}.kicad_pro`;
  project.setProjectFullName(projectPath);

  // A project file, empty but present. The connection graph reads its
  // `net_settings` (`connection_graph.ts` -> `m_NetSettings`), and a project
  // with no file attached answers null there -- which surfaces as "Cannot read
  // properties of null", three frames from the thing that was missing.
  const projectFile = new PROJECT_FILE(projectPath);
  project.setProjectFile(projectFile);
  projectFile.LoadFromFile({});

  const read = (aPath: string): string | null => {
    // The loader asks by absolute path; the caller gave names. Match on the tail
    // so a nested sheet resolves whichever way the file refers to it.
    if (aFiles.has(aPath)) return aFiles.get(aPath)!;
    for (const [name, text] of aFiles) {
      if (aPath.endsWith(`/${name}`) || aPath.endsWith(name)) return text;
    }
    return null;
  };

  // `LoadSchematic` catches the parse and returns null, so a server that used it
  // could only say "did not load". These are its steps, in its order, so a
  // failure arrives with the message the parser or the pruner produced.
  const schematic = new SCHEMATIC(project);
  schematic.CreateDefaultScreens();

  const loader = new SCH_IO_KICAD_SEXPR('eeschema');
  const rootSheet = loader.LoadSchematicFile(
    aRootName,
    schematic,
    project.GetProjectPath(),
    read,
  );
  if (!rootSheet) throw new Error(`${aRootName} parsed to no root sheet`);

  schematic.SetTopLevelSheets([rootSheet]);
  if (rootSheet.GetName() === '') rootSheet.SetName(aRootName.replace(/^.*\//, '').replace(/\.kicad_sch$/, ''));

  const sheetList = schematic.BuildSheetListSortedByPageNumbers();
  const screens = new SCH_SCREENS(schematic.Root());
  for (let screen = screens.GetFirst(); screen; screen = screens.GetNext()) {
    screen.UpdateLocalLibSymbolLinks();
  }

  schematic.SetCurrentSheet(sheetList[0]!);
  schematic.ConnectionGraph().Reset();
  schematic.RecalculateConnections(null, SCH_CLEANUP_FLAGS.GLOBAL_CLEANUP);
  schematic.ResolveERCExclusionsPostUpdate();
  schematic.SetSheetNumberAndCount();
  schematic.RecomputeIntersheetRefs();

  for (const sheet of sheetList) {
    sheet.UpdateAllScreenReferences();
    sheet.LastScreen()?.TestDanglingEnds(null, null);
  }

  schematic.ConnectionGraph().Recalculate(sheetList, true);

  return { schematic, fileName: aRootName, files: new Map(aFiles) };
}

/**
 * Every sheet, by name, as a save would write it.
 *
 * `serializeSchematic` writes the *hierarchy* from the root, so one call is the
 * whole project; the map exists so a caller can see which sheets it got.
 */

/**
 * The schematic as text, as File > Save writes it.
 *
 * `SCH_IO_KICAD_SEXPR::SaveSchematicFile`, the live-model writer the editor's own
 * save uses. **Not** `serializeSchematic`: that one takes the record-based model
 * the parser produces (`types.js`), and handed a live `SCHEMATIC` it fails three
 * frames down reading `.items` off nothing.
 */
export function schematicText(aSession: SchematicSession): string {
  // The **top-level** sheet, not `Root()`. `Root()` is the virtual sheet above
  // the hierarchy -- nil uuid, no screen of its own -- so saving it writes an
  // empty `(kicad_sch)` with no lib_symbols and no items. The file's own root is
  // the first entry in `GetTopLevelSheets()`.
  const root = aSession.schematic.GetTopLevelSheets()[0];

  if (!root) throw new Error(`${aSession.fileName} has no top-level sheet`);

  return new SCH_IO_KICAD_SEXPR('eeschema').SaveSchematicFile(root, aSession.schematic);
}

/**
 * Every sheet, by name, as a save would write it.
 *
 * Saving writes the *hierarchy* from the root, so one text is the whole project;
 * the map exists so a caller can see which sheets it got.
 */
export function serializeSchematicSession(aSession: SchematicSession): Map<string, string> {
  const text = schematicText(aSession);
  const out = new Map<string, string>();
  const screens = new SCH_SCREENS(aSession.schematic.Root());

  for (let i = 0; i < screens.GetCount(); i++) {
    const screen = screens.GetScreen(i);
    if (!screen) continue;
    out.set((screen.GetFileName() || aSession.fileName).replace(/^.*\//, ''), text);
  }

  if (out.size === 0) out.set(aSession.fileName, text);
  return out;
}

/** One ERC finding, flattened for a wire message. */
export interface ErcFinding {
  severity: 'error' | 'warning';
  /** The check's settings key, e.g. `pin_not_connected`. */
  code: string;
  message: string;
  /** Pins as REF.PIN, symbols by reference, wires by kind and position in mm. */
  items: string[];
}

/**
 * Run ERC over the loaded schematic.
 *
 * `schErcLines` builds the connection graph and runs every provider, which is
 * the expensive half of this server's whole schematic story -- seconds on a
 * large hierarchy. Everything it finds is returned, errors and warnings alike;
 * filtering is the caller's business.
 */
export function runErc(aSession: SchematicSession): ErcFinding[] {
  const lines: SchErcLine[] = schErcLines(aSession.schematic, true);

  return lines.map((l) => ({
    severity: l.severity,
    code: l.code,
    message: l.message,
    items: l.items,
  }));
}

/** A cheap summary, for a caller that wants to know what it opened. */
export function summariseSchematic(aSession: SchematicSession): {
  sheets: number;
  items: number;
  titleBlock: string;
} {
  const sch = aSession.schematic;
  const screens = new SCH_SCREENS(sch.Root());
  let items = 0;

  for (let i = 0; i < screens.GetCount(); i++) {
    items += screens.GetScreen(i)?.Items().size() ?? 0;
  }

  return {
    sheets: screens.GetCount(),
    items,
    // On the root *screen*, not the schematic: a title block belongs to a sheet.
    titleBlock: sch.RootScreen()?.GetTitleBlock().GetTitle() || '',
  };
}
