// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * Documents, kept loaded on the server.
 *
 * ### What a session is
 *
 * One loaded document and the frame that owns it. The frame is the same
 * window-less `PCB_BASE_EDIT_FRAME` subclass the repo's own `board_commit`
 * test builds: a board, a `TOOL_MANAGER`, settings -- everything a commit or a
 * DRC needs, and no DOM. That pattern is what makes a server possible at all,
 * and it was already in the codebase before this file existed.
 *
 * ### Why sessions are bounded
 *
 * A session holds a whole board in memory. The 81 MB Jetson board measured
 * 787 MB resident, and a DRC worker on top of that added another 114 MB. So the
 * cap is not a nicety: without it a server with a handful of large boards open
 * is out of memory. `MAX_SESSIONS` is small on purpose, and eviction is LRU.
 *
 * ### Why the load is the text
 *
 * A `BOARD` is a graph of class instances and cannot cross a wire, so the
 * session is built from the same text the editor loads: the `.kicad_pcb`, its
 * `.kicad_pro` and `.kicad_dru`. This is `drc_job.ts`'s own rule, applied to a
 * server instead of a worker.
 */

import { randomUUID } from 'node:crypto';
import { Code, ConnectError } from '@connectrpc/connect';
import { EMBEDDED_FILES } from '@vyzorix/common/embedded_files.js';
import { FRAME_T } from '@vyzorix/common/frame_type.js';
import { PGM_BASE, SETTINGS_MANAGER, SetPgm } from '@vyzorix/common/pgm_base.js';
import { PCB_LAYER_ID } from '@vyzorix/common/layer_id.js';
import { TOOL_MANAGER } from '@vyzorix/common/tool/tool_manager.js';
import { STRING_FORMATTER } from '@vyzorix/common/richio.js';
import { BOX2I } from '@vyzorix/kimath/src/math/box2.js';
import type { CONNECTIVITY_DATA } from '@vyzorix/pcbnew/connectivity/connectivity_data.js';
import { loadSchematic, type SchematicSession } from './schematic.js';
import { BOARD } from '@vyzorix/pcbnew/board.js';
import { BOARD_COMMIT } from '@vyzorix/pcbnew/board_commit.js';
import type { BOARD_ITEM_CONTAINER } from '@vyzorix/pcbnew/board_item_container.js';
import { PCB_BASE_EDIT_FRAME } from '@vyzorix/pcbnew/pcb_base_edit_frame.js';
import { PCB_IO_KICAD_SEXPR } from '@vyzorix/pcbnew/pcb_io/kicad_sexpr/pcb_io_kicad_sexpr.js';
import { PCB_TRACK } from '@vyzorix/pcbnew/pcb_track.js';
import { PCB_VIA } from '@vyzorix/pcbnew/pcb_track.js';
import { PCBNEW_SETTINGS } from '@vyzorix/pcbnew/pcbnew_settings.js';
import { loadBoardForDrc } from '@vyzorix/pcbnew/browser/drc_job.js';
import {
  FormatFootprintForLibrary,
  ParseFootprintFile,
  footprintSaveClone,
} from '@vyzorix/pcbnew/pcb_io/kicad_sexpr/pcb_io_kicad_sexpr.js';
import type { FOOTPRINT } from '@vyzorix/pcbnew/footprint.js';
import { SCH_IO_KICAD_SEXPR_PARSER } from '@vyzorix/eeschema/sch_io/kicad_sexpr/sch_io_kicad_sexpr_parser.js';
import { SCH_IO_KICAD_SEXPR_LIB_CACHE } from '@vyzorix/eeschema/sch_io/kicad_sexpr/sch_io_kicad_sexpr_lib_cache.js';
import type { LIB_SYMBOL } from '@vyzorix/eeschema/lib_symbol.js';
import type { BOARD_ITEM } from '@vyzorix/pcbnew/board_item.js';
import type { DocumentKind } from '@vyzorix/designer/src/gen/vyzorix/engine/v1/engine_pb.js';
import type { ConstraintSet } from '@vyzorix/common/constraints/constraint_model.js';
import type { SessionDrag } from './drag.js';

/** How many documents may be loaded at once. Each is a whole board. */
const MAX_SESSIONS = 4;

/**
 * A frame with no window: the model, the settings and the tool manager.
 *
 * Identical in shape to `TEST_PCB_EDIT_FRAME` in
 * `qa/unittests/pcbnew/board_commit.test.ts`, which is where the pattern was
 * proven -- a commit needs a tool manager and a settings store, and neither
 * needs a DOM.
 */
/**
 * Exported so `edits.ts` can drive the router against the same frame a commit
 * uses: `routeHeadless` wants a commit host, and this is the one the session
 * already has.
 */
export class SERVER_PCB_FRAME extends PCB_BASE_EDIT_FRAME {
  readonly settings = new PCBNEW_SETTINGS();

  constructor(board: BOARD) {
    super(FRAME_T.FRAME_PCB_EDITOR);
    this.SetBoard(board);
    this.m_toolManager = new TOOL_MANAGER();
    this.m_toolManager.SetEnvironment(board, null, null, this.settings, this);
  }

  GetName(): string {
    return 'PcbFrame';
  }
  GetModel(): BOARD_ITEM_CONTAINER | null {
    return this.m_pcb;
  }
  GetPcbNewSettings(): PCBNEW_SETTINGS {
    return this.settings;
  }

  /**
   * `PCB_EDIT_FRAME::ExchangeFootprint`, which the netlist updater calls to
   * replace a footprint whose shape changed. Swapping one is the footprint
   * editor's job — it rewrites pads, fields and 3D models against a dialog —
   * and the engine has no library to swap one *from*. The updater only reaches
   * this when a loader hands it a footprint, so it staying unreachable is what
   * makes the netlist update safe to run headless.
   */
  ExchangeFootprint(): never {
    throw new Error(
      'the engine cannot exchange footprints: it has no footprint library, and the ' +
        'replacement would rewrite pads and fields against a library shape it cannot see',
    );
  }
}

/** One open document. */
export interface Session {
  id: string;
  kind: DocumentKind;
  fileName: string;
  board: BOARD;
  frame: SERVER_PCB_FRAME;
  projectText: string | null;
  rulesText: string | null;
  /** Bumped by every landed edit; the client echoes it back to catch staleness. */
  version: number;
  /** True when an edit has landed since the last save. */
  modified: boolean;
  /** Last time this session was touched, for LRU eviction. */
  touched: number;
  /**
   * The connectivity graph, kept between calls.
   *
   * Building it is O(board) -- 210 footprints and 1638 tracks on One-Air-Max --
   * so a pan must not rebuild it. `connectivityStamp` is the board timestamp it
   * was built at: an edit bumps that, and the next ratsnest query rebuilds.
   */
  connectivity: CONNECTIVITY_DATA | null;
  connectivityStamp: number;
  /** The digest this session was opened for, or '' when the client sent none. */
  contentHash: string;
  /**
   * Set for a schematic session, null for a board.
   *
   * The two documents share nothing below the `Session` wrapper -- no board, no
   * frame, no connectivity -- so the wrapper carries whichever one the kind
   * named and every board-only path is guarded on `board`.
   */
  schematic: SchematicSession | null;
  /**
   * Set for a footprint session, null otherwise.
   *
   * A `.kicad_mod` is one `FOOTPRINT` with no board; the footprint jobs
   * (`fp_export_svg`, `fp_upgrade`) are the only things that read it, and the
   * board-only paths refuse the session by name.
   */
  footprint: FOOTPRINT | null;
  /**
   * Set for a symbol-library session, null otherwise.
   *
   * A `.kicad_sym` is a map of `LIB_SYMBOL`s, not a placed schematic symbol; the
   * symbol jobs (`sym_export_svg`, `sym_upgrade`) read it, and everything else
   * refuses the session by name.
   */
  symbol: SymbolSession | null;
  /**
   * The constraint set applied to this session, if any, and the `.kicad_dru`
   * text it generated. The project's own rules stay in `rulesText`; the engine
   * appends this block when it runs DRC.
   */
  constraintSet?: ConstraintSet | null;
  constraintDrcText?: string;
  /**
   * Previous netclass assignments and the classes this set created, so clearing
   * the set puts the board back as it was.
   */
  constraintAssignments?: Map<string, Set<string> | null> | null;
  constraintNetclasses?: string[] | null;
  /**
   * The interactive drag in progress, if any. The router holds the drag in a
   * branch of its node until it is released, so the session is what keeps the
   * branch (and the live electrical tracker following it) alive between calls.
   */
  drag?: SessionDrag | null;
}

/** One parsed symbol library. */
export interface SymbolSession {
  /** Symbol name to `LIB_SYMBOL`, as `ParseLib` filled it. */
  symbols: Map<string, LIB_SYMBOL>;
  fileName: string;
}

/** What `open` needs, mirroring `OpenDocumentRequest`. */
export interface OpenInput {
  kind: DocumentKind;
  fileName: string;
  text: string;
  projectText?: string;
  rulesText?: string;
  /**
   * A digest of `text`, hex.
   *
   * The cache key. `text` may be empty when this names a session the store
   * still holds -- that is the whole point: a re-open costs a few hundred bytes
   * instead of the board.
   */
  contentHash?: string;
  /** A schematic hierarchy's other sheets, by file name. Boards ignore it. */
  sheetFiles?: Record<string, string>;
}

let codecReady: Promise<void> | null = null;

/**
 * The program object, once.
 *
 * Several engine paths read `Pgm()` -- ERC among them -- and the board path
 * avoided it only because nothing it called did. A server has no application to
 * have set one up, so it does here, exactly as the render worker does before it
 * draws: a `PGM_BASE` over a settings manager, installed once for the process.
 */
let pgmReady = false;

function ensurePgm(): void {
  if (pgmReady) return;
  SetPgm(new PGM_BASE(null, new SETTINGS_MANAGER()));
  pgmReady = true;
}

/** The embedded-file codec, initialised once. */
function ensureCodec(): Promise<void> {
  codecReady ??= EMBEDDED_FILES.InitCodec();
  return codecReady;
}

/**
 * The session store.
 *
 * Not a class per session: sessions share the eviction policy and the codec
 * promise, and there is exactly one store per process.
 */
export class SessionStore {
  private readonly sessions = new Map<string, Session>();
  /** content key -> session id, so a re-open finds the board it already has. */
  private readonly byContent = new Map<string, string>();
  private clock = 0;

  /** Load a document and hand back its session. */
  async open(input: OpenInput): Promise<{ session: Session; notices: string[]; reused: boolean }> {
    await ensureCodec();
    ensurePgm();
    const notices: string[] = [];

    // A re-open of a document the store still holds costs nothing: no parse,
    // no upload. Keyed by content digest because a browser tab cannot be relied
    // on to keep a session id across a reload, and the bytes can.
    const key = input.contentHash ? `${input.kind}:${input.contentHash}` : null;
    if (key) {
      const held = this.sessions.get(this.byContent.get(key) ?? '');
      if (held) {
        held.touched = ++this.clock;
        return { session: held, notices, reused: true };
      }
      if (input.text === '') {
        // Claimed a held session, sent no bytes, and there is none. This is an
        // ordinary outcome -- the client probes first and sends the bytes when
        // the answer is no -- so it is `not_found`, not an error the client
        // should treat as a fault or log.
        throw new ConnectError(
          'open: no session holds this content_hash; send the document text',
          Code.NotFound,
        );
      }
    }

    // The document kinds the contract carries. A call for one this server does
    // not implement says so rather than returning an empty document that looks
    // loaded.
    if (input.kind === 2 /* DOCUMENT_KIND_SCHEMATIC */) {
      return this.openSchematic(input, notices, key);
    }

    if (input.kind === 3 /* DOCUMENT_KIND_FOOTPRINT */) {
      return this.openFootprint(input, notices, key);
    }

    if (input.kind === 4 /* DOCUMENT_KIND_SYMBOL */) {
      return this.openSymbol(input, notices, key);
    }

    if (input.kind !== 1 /* DOCUMENT_KIND_PCB */) {
      throw new ConnectError(
        `open: document kind ${input.kind} is not implemented on the server yet (PCB, schematic, footprint and symbol are)`,
        Code.Unimplemented,
      );
    }

    const board = loadBoardForDrc({
      boardText: input.text,
      boardPath: input.fileName,
      boardUuid: randomUUID(),
      projectText: input.projectText ?? null,
      rulesText: input.rulesText ?? null,
      rulesPath: input.rulesText ? `${input.fileName}.kicad_dru` : '',
    });

    const frame = new SERVER_PCB_FRAME(board);
    const session: Session = {
      id: randomUUID(),
      kind: input.kind,
      fileName: input.fileName,
      board,
      frame,
      projectText: input.projectText ?? null,
      rulesText: input.rulesText ?? null,
      version: 1,
      modified: false,
      touched: ++this.clock,
      connectivity: null,
      connectivityStamp: -1,
      contentHash: input.contentHash ?? '',
      schematic: null,
      footprint: null,
      symbol: null,
    };

    if (key) this.byContent.set(key, session.id);

    this.evictIfNeeded();
    this.sessions.set(session.id, session);
    return { session, notices, reused: false };
  }

  get(id: string): Session {
    const s = this.sessions.get(id);
    if (!s) throw new Error(`no such session: ${id}`);
    s.touched = ++this.clock;
    return s;
  }

  close(id: string): void {
    const s = this.sessions.get(id);
    if (s?.contentHash) this.byContent.delete(`${s.kind}:${s.contentHash}`);
    this.sessions.delete(id);
  }

  /** Drop the least-recently-used session when the cap is reached. */
  private evictIfNeeded(): void {
    while (this.sessions.size >= MAX_SESSIONS) {
      let oldest: Session | null = null;
      for (const s of this.sessions.values()) {
        if (!oldest || s.touched < oldest.touched) oldest = s;
      }
      if (!oldest) return;
      this.sessions.delete(oldest.id);
      if (oldest.contentHash) this.byContent.delete(`${oldest.kind}:${oldest.contentHash}`);
    }
  }

  /** For a shutdown hook: how many are open. */
  get size(): number {
    return this.sessions.size;
  }

  /**
   * Open a schematic: the root sheet plus whatever the hierarchy includes.
   *
   * A schematic has no board and no frame, so the board slots stay null and the
   * board-only tools refuse it by name rather than dereferencing nothing.
   */
  private openSchematic(
    input: OpenInput,
    notices: string[],
    key: string | null,
  ): { session: Session; notices: string[]; reused: boolean } {
    const files = new Map<string, string>(Object.entries(input.sheetFiles ?? {}));
    files.set(input.fileName, input.text);

    const loaded = loadSchematic(input.fileName, files);

    const session: Session = {
      id: randomUUID(),
      kind: input.kind,
      fileName: input.fileName,
      // The board slots: a schematic has neither.
      board: nullBoard(),
      frame: nullFrame(),
      projectText: input.projectText ?? null,
      rulesText: input.rulesText ?? null,
      version: 1,
      modified: false,
      touched: ++this.clock,
      connectivity: null,
      connectivityStamp: -1,
      contentHash: input.contentHash ?? '',
      schematic: loaded,
      footprint: null,
      symbol: null,
    };

    if (key) this.byContent.set(key, session.id);

    this.evictIfNeeded();
    this.sessions.set(session.id, session);
    return { session, notices, reused: false };
  }

  /**
   * Open a footprint: one `.kicad_mod`, parsed with the footprint reader.
   *
   * A footprint has no board and no frame, so those slots stay null and the
   * board-only tools refuse it by name. The footprint jobs read `s.footprint`.
   */
  private openFootprint(
    input: OpenInput,
    notices: string[],
    key: string | null,
  ): { session: Session; notices: string[]; reused: boolean } {
    const footprint = ParseFootprintFile(input.text, input.fileName);

    const session: Session = {
      id: randomUUID(),
      kind: input.kind,
      fileName: input.fileName,
      board: nullBoard(),
      frame: nullFrame(),
      projectText: input.projectText ?? null,
      rulesText: input.rulesText ?? null,
      version: 1,
      modified: false,
      touched: ++this.clock,
      connectivity: null,
      connectivityStamp: -1,
      contentHash: input.contentHash ?? '',
      schematic: null,
      footprint,
      symbol: null,
    };

    if (key) this.byContent.set(key, session.id);

    this.evictIfNeeded();
    this.sessions.set(session.id, session);
    return { session, notices, reused: false };
  }

  /**
   * Open a symbol library: one `.kicad_sym`, parsed with the library reader.
   *
   * A derived symbol's draw items live in its parent, so the parent links are
   * restored here the way `SCH_IO_KICAD_SEXPR_LIB_CACHE::updateParentSymbolLinks`
   * does — without them `Flatten()` and `GetRootSymbol()` have nothing to walk.
   */
  private openSymbol(
    input: OpenInput,
    notices: string[],
    key: string | null,
  ): { session: Session; notices: string[]; reused: boolean } {
    const symbols = new Map<string, LIB_SYMBOL>();
    new SCH_IO_KICAD_SEXPR_PARSER(input.text, input.fileName).ParseLib(symbols);

    for (const symbol of symbols.values()) {
      const parentName = symbol.GetParentName();
      if (parentName === '') continue;

      const parent = symbols.get(parentName);
      if (!parent) {
        notices.push(`symbol ${symbol.GetName()}: its parent "${parentName}" is not in this library`);
        continue;
      }
      symbol.SetLibParent(parent);
    }

    const session: Session = {
      id: randomUUID(),
      kind: input.kind,
      fileName: input.fileName,
      board: nullBoard(),
      frame: nullFrame(),
      projectText: input.projectText ?? null,
      rulesText: input.rulesText ?? null,
      version: 1,
      modified: false,
      touched: ++this.clock,
      connectivity: null,
      connectivityStamp: -1,
      contentHash: input.contentHash ?? '',
      schematic: null,
      footprint: null,
      symbol: { symbols, fileName: input.fileName },
    };

    if (key) this.byContent.set(key, session.id);

    this.evictIfNeeded();
    this.sessions.set(session.id, session);
    return { session, notices, reused: false };
  }
}

/**
 * The null a schematic session puts where a board would be.
 *
 * A sentinel rather than `null` so the type stays `BOARD` and every board-only
 * caller fails with "no board" from `requireBoard` instead of a null dereference
 * three frames deep. Nothing reads it: `requireBoard` is the only route.
 */
function nullBoard(): BOARD {
  return null as unknown as BOARD;
}

/** The same, for the frame. */
function nullFrame(): SERVER_PCB_FRAME {
  return null as unknown as SERVER_PCB_FRAME;
}

/** The board, or a clear refusal for a schematic session. */
export function requireBoard(s: Session): BOARD {
  if (!s.board) {
    throw new Error(`this is a schematic session (${s.fileName}); that tool needs a board`);
  }
  return s.board;
}

/** The footprint, or a clear refusal for a board or schematic session. */
export function requireFootprint(s: Session): FOOTPRINT {
  if (!s.footprint) {
    throw new Error(`this is not a footprint session (${s.fileName}); that tool needs a footprint`);
  }
  return s.footprint;
}

/** The symbol library, or a clear refusal for any other session. */
export function requireSymbol(s: Session): SymbolSession {
  if (!s.symbol) {
    throw new Error(`this is not a symbol session (${s.fileName}); that tool needs a symbol library`);
  }
  return s.symbol;
}

/** A cheap summary of a loaded board. */
export function summarise(s: Session): {
  footprintCount: number;
  trackCount: number;
  zoneCount: number;
  netCount: number;
  copperLayers: number;
} {
  if (s.footprint) {
    return { footprintCount: 1, trackCount: 0, zoneCount: 0, netCount: 0, copperLayers: 0 };
  }

  if (s.symbol) {
    return { footprintCount: 0, trackCount: 0, zoneCount: 0, netCount: 0, copperLayers: 0 };
  }

  const board = s.board;
  const copperLayers = board.GetCopperLayerCount();
  return {
    footprintCount: board.Footprints().length,
    trackCount: board.Tracks().length,
    zoneCount: board.Zones().length,
    netCount: board.GetNetCount(),
    copperLayers,
  };
}

/**
 * The board's preamble, with every item stripped out.
 *
 * ### What this is for
 *
 * The painter cannot hold a whole board on a phone, but it does need the
 * *frame* a board is drawn in: layers and their names, the stackup, the design
 * settings, the net table and the paper size. All of that is written by
 * `buildSkeletonBoard` and is a function of the BOARD's settings, not of its
 * items.
 *
 * So the worker gets this -- a real board that parses to a real BOARD with
 * every collection empty -- and then asks `GetRegion` for the items actually on
 * screen. The painter draws a board holding tens of items instead of thousands,
 * with identical settings.
 *
 * ### How it is built
 *
 * A second BOARD carrying the same design settings, page and title block, with
 * no items. The writer then does the work: on One-Air-Max that is 2 787 bytes
 * against 2.4 MB for the full board. Nothing here parses or filters text -- the
 * writer decides what a preamble is, which is the only definition that stays
 * right when the format changes.
 */
export function skeletonText(s: Session): string {
  const empty = buildSkeletonBoard(s.board);
  const fmt = new STRING_FORMATTER();
  new PCB_IO_KICAD_SEXPR().FormatBoardToFormatter(fmt, empty);
  return fmt.GetString();
}

/**
 * A BOARD with `aSource`'s settings and none of its items.
 *
 * The settings object is *assigned into* the new board's own
 * (`SetDesignSettings` copies rather than aliases), so the skeleton cannot
 * mutate the session's board by being formatted.
 */
export function buildSkeletonBoard(aSource: BOARD): BOARD {
  const empty = new BOARD();
  empty.SetDesignSettings(aSource.GetDesignSettings());
  empty.SetPageSettings(aSource.GetPageSettings());
  empty.SetTitleBlock(aSource.GetTitleBlock());
  empty.SetFileName(aSource.GetFileName());
  return empty;
}

/**
 * The ratsnest lines that touch a region.
 *
 * ### Why the server computes this
 *
 * A ratsnest is a property of the whole board's connectivity: which pads share
 * a net, and which of those are still unconnected. A client holding only a
 * viewport cannot work it out, and building the connectivity graph on the client
 * is most of what a phone cannot afford. So the server builds it -- over the
 * items it already has -- and hands back the lines that are on screen.
 *
 * ### Why `GetRatsnestForItems`
 *
 * The tempting shortcut is to send every edge of every visible net, but that
 * puts lines on screen whose other end is off it, and the client would draw
 * stubs into nothing. `GetRatsnestForItems` keeps only edges whose *both* ends
 * are in the requested set, which is the same rule the renderer applies to the
 * items it drew.
 *
 * ### The cost
 *
 * Building connectivity is the expensive part, and it is O(board) however small
 * the region is. So the result is cached per session against the board's
 * timestamp: panning a board that has not changed costs a lookup, not a rebuild.
 */
export function ratsnestInRegion(
  s: Session,
  region: { x: number; y: number; w: number; h: number },
): { x1: number; y1: number; x2: number; y2: number; netCode: number }[] {
  const hits = itemsInRegion(s, region, true);
  if (hits.length === 0) return [];

  const connectivity = ensureConnectivity(s);
  const items = hits.map((h) => h.item);

  const edges = connectivity.GetRatsnestForItems(items);

  const out: { x1: number; y1: number; x2: number; y2: number; netCode: number }[] = [];

  for (const edge of edges) {
    const src = edge.GetSourceNode();
    const dst = edge.GetTargetNode();
    if (!src || !dst) continue;
    if (!edge.IsVisible()) continue;

    const a = edge.GetSourcePos();
    const b = edge.GetTargetPos();

    out.push({ x1: a.x, y1: a.y, x2: b.x, y2: b.y, netCode: src.Parent()?.GetNetCode() ?? 0 });
  }

  return out;
}

/**
 * The session's connectivity, rebuilt only when the board has changed.
 *
 * `BuildConnectivity` is the O(board) part: on One-Air-Max it walks 210
 * footprints and 1638 tracks. It has to happen once for a ratsnest to exist at
 * all, and must not happen again for a pan.
 */
function ensureConnectivity(s: Session): CONNECTIVITY_DATA {
  const stamp = s.board.GetTimeStamp();
  if (!s.connectivity || s.connectivityStamp !== stamp) {
    s.board.BuildConnectivity();
    const data = s.board.GetConnectivity();
    s.connectivity = data;
    s.connectivityStamp = stamp;
  }
  return s.connectivity!;
}

/** The document as text, as File > Save writes it. */
export function documentText(s: Session): string {
  if (s.footprint) {
    // `FootprintSave` normalises a clone (orientation zero, front layer) before
    // formatting; the session's own footprint is left untouched.
    const clone = s.footprint.Clone();
    footprintSaveClone(clone);
    return FormatFootprintForLibrary(clone);
  }

  if (s.symbol) {
    // `SaveLibrary`'s text, without a file: the same `FormatLibrary` the cache
    // writes through `Save()`.
    return SCH_IO_KICAD_SEXPR_LIB_CACHE.FormatLibrary([...s.symbol.symbols.values()]);
  }

  const fmt = new STRING_FORMATTER();
  new PCB_IO_KICAD_SEXPR().FormatBoardToFormatter(fmt, s.board);
  return fmt.GetString();
}

/** Find an item by its KiCad UUID, across the board's collections. */
export function findItem(s: Session, uuid: string): BOARD_ITEM | null {
  // `KIID` is the uuid's string form here (`common/kiid.ts`), not a class with
  // an `AsString()`; comparing it directly is the whole test.
  const match = (it: BOARD_ITEM): boolean => it.m_Uuid === uuid;
  for (const t of s.board.Tracks()) if (match(t)) return t;
  for (const f of s.board.Footprints()) if (match(f)) return f;
  for (const z of s.board.Zones()) if (match(z)) return z;
  for (const d of s.board.Drawings()) if (match(d)) return d;
  return null;
}

/**
 * Every item whose bounding box touches `region`.
 *
 * The client must draw the board, and the painter cannot move off the device
 * (`browser_support.ts`: there is no second renderer behind OPENGL_GAL). What
 * can move is how much of the board the client holds: the 81 MB Jetson board
 * is 787 MB resident, and holding all of it is what makes a phone tab die. A
 * viewport-shaped query is the primitive that fixes that -- ask for what is on
 * screen, draw it, discard it when the view moves.
 *
 * `intersecting` chooses between "touches the region" and "entirely inside".
 * Touching is what a canvas needs: a track that starts off-screen and ends on
 * it must still be drawn.
 */
export function itemsInRegion(
  s: Session,
  region: { x: number; y: number; w: number; h: number },
  intersecting: boolean,
): { item: BOARD_ITEM; box: BOX2I }[] {
  const query = new BOX2I({ x: region.x, y: region.y }, { x: region.w, y: region.h });
  const found: { item: BOARD_ITEM; box: BOX2I }[] = [];

  const consider = (item: BOARD_ITEM): void => {
    let box: BOX2I;
    try {
      box = (item as unknown as { GetBoundingBox(): BOX2I }).GetBoundingBox();
    } catch {
      return; // an item with no extent cannot be in a region
    }
    if (intersecting ? query.Intersects(box) : box.Intersects(query)) found.push({ item, box });
  };

  for (const t of s.board.Tracks()) consider(t);
  for (const f of s.board.Footprints()) consider(f);
  for (const z of s.board.Zones()) consider(z);
  for (const d of s.board.Drawings()) consider(d);

  return found;
}

/**
 * The s-expression text of one item, for a patch.
 *
 * The formatter is the *writer's* `Format(item)`, not a method on the item:
 * `PCB_IO_KICAD_SEXPR::Format` switches on the item's type and calls the right
 * per-type formatter (`formatTrack`, `formatZone`, ...), which is the only
 * place that knows the s-expression shape of each.
 *
 * `omitZoneFill` drops a zone's `(filled_polygon ...)` blocks from the result.
 * That is not a cosmetic trim: a filled zone is the largest thing on a board by
 * a wide margin -- on One-Air-Max a single zone's fill was 779 KB of the 786 KB
 * a viewport query returned, so a client fetching a screenful paid for copper
 * it would refill anyway. The outline stays, which is what a zone needs to be
 * recognised and drawn as an unfilled shape.
 */
export function itemText(item: BOARD_ITEM, opts?: { omitZoneFill?: boolean }): string {
  const writer = new PCB_IO_KICAD_SEXPR();
  const fmt = new STRING_FORMATTER();
  writer.SetOutputFormatter(fmt);
  writer.Format(item);

  const text = fmt.GetString();
  if (!opts?.omitZoneFill) return text;

  // Remove whole `(filled_polygon ...)` forms. They are emitted last in a
  // zone's text, one per layer per outline, and balanced, so a scan that counts
  // parens is exact -- a regex over nested parens would not be.
  return stripForms(text, 'filled_polygon');
}

/**
 * Remove every balanced `(<name> ...)` form from `text`.
 *
 * Counts depth rather than matching a pattern: the bodies are nested
 * s-expressions of unbounded depth, and any regex that "works" on today's
 * syntax quietly stops matching on tomorrow's.
 */
export function stripForms(text: string, name: string): string {
  const needle = `(${name}`;
  let out = '';
  let i = 0;

  for (;;) {
    const start = text.indexOf(needle, i);
    if (start === -1) {
      out += text.slice(i);
      return out;
    }
    out += text.slice(i, start);

    // Walk forward to the matching close paren.
    let depth = 0;
    let j = start;
    for (; j < text.length; j++) {
      const c = text[j];
      if (c === '(') depth++;
      else if (c === ')') {
        depth--;
        if (depth === 0) {
          j++;
          break;
        }
      }
    }
    i = j;
  }
}

export { BOARD_COMMIT, PCB_TRACK, PCB_VIA, PCB_LAYER_ID };
