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
import { PCB_LAYER_ID } from '@vyzorix/common/layer_id.js';
import { TOOL_MANAGER } from '@vyzorix/common/tool/tool_manager.js';
import { STRING_FORMATTER } from '@vyzorix/common/richio.js';
import type { BOARD } from '@vyzorix/pcbnew/board.js';
import { BOARD_COMMIT } from '@vyzorix/pcbnew/board_commit.js';
import type { BOARD_ITEM_CONTAINER } from '@vyzorix/pcbnew/board_item_container.js';
import { PCB_BASE_EDIT_FRAME } from '@vyzorix/pcbnew/pcb_base_edit_frame.js';
import { PCB_IO_KICAD_SEXPR } from '@vyzorix/pcbnew/pcb_io/kicad_sexpr/pcb_io_kicad_sexpr.js';
import { PCB_TRACK } from '@vyzorix/pcbnew/pcb_track.js';
import { PCB_VIA } from '@vyzorix/pcbnew/pcb_track.js';
import { PCBNEW_SETTINGS } from '@vyzorix/pcbnew/pcbnew_settings.js';
import { loadBoardForDrc } from '@vyzorix/pcbnew/browser/drc_job.js';
import type { BOARD_ITEM } from '@vyzorix/pcbnew/board_item.js';
import type { DocumentKind } from '@vyzorix/designer/src/gen/vyzorix/engine/v1/engine_pb.js';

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
class SERVER_PCB_FRAME extends PCB_BASE_EDIT_FRAME {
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
}

/** What `open` needs, mirroring `OpenDocumentRequest`. */
export interface OpenInput {
  kind: DocumentKind;
  fileName: string;
  text: string;
  projectText?: string;
  rulesText?: string;
}

let codecReady: Promise<void> | null = null;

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
  private clock = 0;

  /** Load a document and hand back its session. */
  async open(input: OpenInput): Promise<{ session: Session; notices: string[] }> {
    await ensureCodec();
    const notices: string[] = [];

    // Only boards are implemented so far. The contract carries the other kinds
    // because a client should not have to change when they arrive; a call for
    // one says so rather than returning an empty document that looks loaded.
    if (input.kind !== 1 /* DOCUMENT_KIND_PCB */) {
      throw new ConnectError(
        `open: document kind ${input.kind} is not implemented on the server yet; only PCB documents are`,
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
    };

    this.evictIfNeeded();
    this.sessions.set(session.id, session);
    return { session, notices };
  }

  get(id: string): Session {
    const s = this.sessions.get(id);
    if (!s) throw new Error(`no such session: ${id}`);
    s.touched = ++this.clock;
    return s;
  }

  close(id: string): void {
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
    }
  }

  /** For a shutdown hook: how many are open. */
  get size(): number {
    return this.sessions.size;
  }
}

/** A cheap summary of a loaded board. */
export function summarise(s: Session): {
  footprintCount: number;
  trackCount: number;
  zoneCount: number;
  netCount: number;
  copperLayers: number;
} {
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

/** The document as text, as File > Save writes it. */
export function documentText(s: Session): string {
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
 * The s-expression text of one item, for a patch.
 *
 * The formatter is the *writer's* `Format(item)`, not a method on the item:
 * `PCB_IO_KICAD_SEXPR::Format` switches on the item's type and calls the right
 * per-type formatter (`formatTrack`, `formatZone`, ...), which is the only
 * place that knows the s-expression shape of each.
 */
export function itemText(item: BOARD_ITEM): string {
  const writer = new PCB_IO_KICAD_SEXPR();
  const fmt = new STRING_FORMATTER();
  writer.SetOutputFormatter(fmt);
  writer.Format(item);
  return fmt.GetString();
}

export { BOARD_COMMIT, PCB_TRACK, PCB_VIA, PCB_LAYER_ID };
