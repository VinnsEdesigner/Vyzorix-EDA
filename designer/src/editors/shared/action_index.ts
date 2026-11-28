// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * The action index: every menu row in every editor, flattened into one
 * searchable table.
 *
 * ### Why it is derived, not written
 *
 * The answer to "where is Print?" is a property of the menu bar, and a menu bar
 * is a function of data (`buildPcbMenus`, `buildMenus`). A hand-written index
 * would be a second copy of that data, and a second copy drifts: someone adds a
 * row, the index does not know, and the palette starts lying about where things
 * are. So the index is built by calling the same builders the editors call,
 * with stub handlers, and walking what comes back.
 *
 * That also makes it self-maintaining. A new menu row appears in the palette
 * the day it appears in the menu, with no second edit.
 *
 * ### What it does not include
 *
 * Rows with no action id. Those are the greyed "not built here yet" entries --
 * `File > Export > STEP/GLB/...` and the like -- which cannot be run, so
 * offering them in a palette whose whole purpose is to run things would be a
 * promise the app cannot keep. They are still *visible* in the menu, in their
 * upstream position, which is where KiCad's parity rules require them.
 *
 * ### Keywords
 *
 * Label and path alone fail the way a menu fails: you have to know the word
 * KiCad chose. "Autoroute" finds nothing, because the row is called *Specctra
 * DSN*. {@link KEYWORDS} carries the words a person would actually type for the
 * rows where that gap is real. It is the one hand-written part, and it is
 * deliberately sparse -- every entry is a case where the label is not how
 * anyone would search.
 */

import type { Menu, MenuItem } from '@vyzorix/wx/menu.js';
import { buildPcbMenus } from '@vyzorix/pcbnew/menubar_pcb_editor.js';
import { buildMenus } from '@vyzorix/eeschema/menubar.js';
import { footprintEditorMenus } from '@vyzorix/pcbnew/menubar_footprint_editor.js';

/** Which editor a row belongs to. */
export type EditorKey = 'pcb' | 'sch' | 'fp';

/** One searchable menu row. */
export interface IndexEntry {
  /** The action id the row dispatches (`MenuItem.id`). Unique per editor. */
  id: string;
  /** The row's label, as drawn. */
  label: string;
  /** The menu path above it, outermost first, e.g. `['File', 'Export']`. */
  path: readonly string[];
  /** The whole trail as one string, for display and matching. */
  breadcrumb: string;
  editor: EditorKey;
  /** The menu accelerator, if the row has one. */
  shortcut?: string;
  /** Words a person would type that the label does not contain. */
  keywords: readonly string[];
}

/**
 * Words the label does not carry.
 *
 * Keyed by action id. Every entry here is a row whose KiCad name is not what a
 * newcomer would search for -- the palette is for people who do not yet speak
 * KiCad, and "the file format's vendor" is not a thing they know.
 */
const KEYWORDS: Readonly<Record<string, readonly string[]>> = {
  // Export formats named after tools, not tasks.
  exportSpecctraDSN: ['autoroute', 'autorouter', 'router export', 'specctra'],
  importSpecctraSession: ['autoroute', 'routed', 'import tracks'],
  exportGenCAD: ['gencad'],
  exportVRML: ['3d', 'wrl', 'model'],
  exportStep: ['step', '3d', 'mechanical', 'cad'],
  exportIdf: ['idf', 'mechanical', 'enclosure'],
  exportIpc2581: ['ipc', 'fab', 'manufacturing'],
  exportIpcD356: ['ipc', 'netlist', 'fab'],
  exportODB: ['odb', 'fab', 'manufacturing'],
  exportGerbers: ['gerber', 'fab', 'manufacture', 'production', 'rs274x'],
  exportDrill: ['drill', 'excellon', 'holes', 'fab'],
  exportPos: ['pick and place', 'position', 'centroid', 'assembly', 'cp'],
  exportBOM: ['bom', 'bill of materials', 'parts list'],
  exportNetlist: ['netlist', 'net'],
  exportPdf: ['pdf', 'print'],
  exportSvg: ['svg', 'vector'],
  exportDxf: ['dxf', 'cad'],
  exportHyperlynx: ['signal integrity', 'hyperlynx', 'simulation'],
  exportStats: ['statistics', 'count', 'report'],

  // Inspectors named after the check, not the thing being checked.
  runDRC: ['drc', 'design rules', 'check', 'errors', 'violations'],
  runERC: ['erc', 'electrical rules', 'check', 'errors'],
  drcDialog: ['drc', 'design rules', 'check', 'errors'],
  ercDialog: ['erc', 'electrical rules', 'check', 'errors'],

  // Layer / stackup work is under Setup.
  boardSetup: ['layers', 'stackup', 'design rules', 'board setup'],
  schematicSetup: ['page size', 'netclass', 'schematic setup'],

  // Things people call by a different name than KiCad does.
  annotateAutomatically: ['annotate', 'reference designators', 'numbering'],
  editSymbolFields: ['bom', 'fields', 'properties', 'table'],
  assignFootprints: ['cvpcb', 'footprint assignment', 'assign'],
  toggleGrid: ['grid', 'snap'],
  zoomFitScreen: ['zoom', 'fit', 'all', 'home'],
  zoomRedraw: ['refresh', 'redraw', 'f5'],

  // Net and connectivity.
  highlightNet: ['net', 'highlight', 'trace'],
  showNetNavigator: ['net', 'navigator', 'browse'],

  // Library work.
  addLibrary: ['library', 'add', 'sym lib'],
  manageSymbolLibs: ['library', 'manage', 'table'],
  manageFootprintLibs: ['library', 'manage', 'table'],
};

const NOOP = (): void => {};

/**
 * Handlers the builders need and the index never calls.
 *
 * Typed as `never` at the call site because the builders take an interface with
 * a dozen members and none of them is reached by walking a tree.
 */
const STUB_HANDLERS = {
  action: NOOP,
  tool: NOOP,
  toggle: NOOP,
  language: 'en',
  onSelectLanguage: NOOP,
  showHotkeys: NOOP,
  showAbout: NOOP,
} as never;

/** Every row of a menu tree, flattened. */
function flatten(menus: readonly Menu[], editor: EditorKey): IndexEntry[] {
  const out: IndexEntry[] = [];

  const visit = (items: readonly MenuItem[], trail: string[]): void => {
    for (const item of items) {
      if (item.sep) continue;
      const label = item.label ?? '';

      if (item.submenu) {
        visit(item.submenu, [...trail, label]);
        continue;
      }

      if (!item.id) continue; // a greyed row with no command behind it

      out.push({
        id: item.id,
        label,
        path: trail,
        breadcrumb: [...trail, label].join(' › '),
        editor,
        shortcut: item.shortcut,
        keywords: KEYWORDS[item.id] ?? [],
      });
    }
  };

  for (const menu of menus) visit(menu.items, [menu.label]);
  return out;
}

/**
 * The whole index, built once.
 *
 * Lazy so importing this module costs nothing until something asks -- the
 * palette does, on first open. Built from the real builders, so it cannot
 * describe a menu the app does not have.
 */
let cached: IndexEntry[] | null = null;

export function actionIndex(): readonly IndexEntry[] {
  if (cached) return cached;

  cached = [
    ...flatten(buildPcbMenus(STUB_HANDLERS, {} as never, {}), 'pcb'),
    ...flatten(buildMenus(STUB_HANDLERS, {} as never), 'sch'),
    ...flatten(footprintEditorMenus(STUB_HANDLERS, {} as never, {} as never), 'fp'),
  ];

  return cached;
}

/** Editor labels for the palette's group headings. */
export const EDITOR_LABEL: Readonly<Record<EditorKey, string>> = {
  pcb: 'PCB Editor',
  sch: 'Schematic Editor',
  fp: 'Footprint Editor',
};

/**
 * Fuzzy subsequence match, the way a command palette matches.
 *
 * Every character of `query` must appear in order in the haystack, so `svpcb`
 * finds "Save a Copy" in the PCB editor. Case- and space-insensitive.
 *
 * Returns a score where lower is better, or null for no match. Consecutive runs
 * and a match at a word boundary score better, so "sav" ranks *Save* above
 * *Save a Copy* above a row where the letters happen to be scattered.
 */
export function fuzzyScore(query: string, haystack: string): number | null {
  const q = query.toLowerCase().replace(/\s+/g, '');
  const h = haystack.toLowerCase();
  if (q === '') return 0;

  let score = 0;
  let qi = 0;
  let lastHit = -2;

  for (let hi = 0; hi < h.length && qi < q.length; hi++) {
    if (h[hi] !== q[qi]) continue;
    // Adjacent to the previous hit: cheap. Otherwise pay per skipped character.
    score += hi === lastHit + 1 ? 1 : 4;
    // A hit right after a word boundary is worth finding.
    if (hi === 0 || /[\s›_\-.]/.test(h[hi - 1] ?? '')) score -= 2;
    lastHit = hi;
    qi++;
  }

  if (qi < q.length) return null;
  // Prefer shorter haystacks when the match quality is otherwise equal.
  return score + h.length * 0.05;
}

/** A scored search result. */
export interface SearchHit {
  entry: IndexEntry;
  score: number;
}

/**
 * Search the index.
 *
 * Matches against the label, the breadcrumb (so "file export" finds the whole
 * submenu) and the keywords. Best score wins per row; ties keep menu order,
 * which is KiCad's own ranking of what matters.
 */
export function searchActions(
  query: string,
  index: readonly IndexEntry[] = actionIndex(),
): SearchHit[] {
  const q = query.trim();
  if (q === '') return index.map((entry) => ({ entry, score: 0 }));

  const hits: SearchHit[] = [];
  for (const entry of index) {
    let best: number | null = null;
    for (const hay of [entry.label, entry.breadcrumb, ...entry.keywords]) {
      const s = fuzzyScore(q, hay);
      if (s !== null && (best === null || s < best)) best = s;
    }
    if (best !== null) hits.push({ entry, score: best });
  }

  return hits.sort((a, b) => a.score - b.score);
}
