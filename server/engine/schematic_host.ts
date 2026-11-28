// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * A schematic frame with no window, and the `SchScriptApi` an edit runs against.
 *
 * ### Why a frame at all
 *
 * `SCH_EDIT_FRAME`'s constructor takes hooks, not widgets -- the same shape as
 * the board editor's window-less frame. It is what `apply_zsch`'s API was written
 * against, so the smallest honest way to run that edit on a server is to give it
 * one. (ERC's `schErcLines` takes the schematic directly and does not need it.)
 *
 * ### Undo, and why it is on the document
 *
 * `EditCommand` is **invertible** (`invert(before)`), but a server does not need
 * to use that: it keeps a snapshot per edit, so undo is popping back to the
 * previous document.
 *
 * That is deliberately *not* the frame's `SCH_COMMIT` stack. A commit there
 * records changes staged through the frame's own live model, which is a
 * different object graph from the record the edit reads and the save writes;
 * mirroring one onto the other is the drift the editor's own bridge documents at
 * length. An undo that pops a document snapshot cannot be wrong, and a schematic
 * is small enough to keep a few.
 */

import { SCH_EDIT_FRAME, type SCH_EDIT_FRAME_HOOKS } from '@vyzorix/eeschema/sch_edit_frame.js';
import type { SchScriptApi } from '@vyzorix/eeschema/sch_script_api.js';
import type { Schematic } from '@vyzorix/eeschema/types.js';

/** How deep the undo history goes. A snapshot is a whole document. */
const MAX_UNDO = 32;

/** What a loaded schematic session edits against. */
export interface SchematicHost {
  frame: SCH_EDIT_FRAME;
  /** The record document: what the edit text reads and what a save writes. */
  readonly doc: Schematic;
  /** The API `applyZsch` takes. */
  api: SchScriptApi;
  /** Undo one edit. False when there is nothing to undo. */
  undo(): boolean;
  /** Redo one undone edit. False when there is nothing to redo. */
  redo(): boolean;
  /** How many undo steps are on the stack. */
  undoDepth(): number;
}

/**
 * A frame with no window: hooks only, answers yes to every question and logs
 * errors instead of showing them.
 */
export function createSchematicHost(aDoc: Schematic): SchematicHost {
  const hooks: SCH_EDIT_FRAME_HOOKS = {
    crossProbingSettings: () => ({}) as ReturnType<SCH_EDIT_FRAME_HOOKS['crossProbingSettings']>,
    saveProject: () => true, // the caller saves; nothing here writes a file
    getNetlist: () => null,
  };

  const frame = new SCH_EDIT_FRAME(hooks);

  let doc = aDoc;
  const undoStack: Schematic[] = [];
  const redoStack: Schematic[] = [];

  const api: SchScriptApi = {
    doc: () => doc,

    /**
     * `applyZsch` has already computed `cmd.apply(staged)` for its own checks,
     * and calls this once per batch to hand the result over. Applying it here
     * against the host's document gives the same document -- `apply` must not
     * mutate its input -- and keeps this host the only owner of what `doc()`
     * answers next.
     */
    runCommand: (cmd) => {
      undoStack.push(doc);
      if (undoStack.length > MAX_UNDO) undoStack.shift();
      redoStack.length = 0;
      doc = cmd.apply(doc);
    },

    annotatePlacement: (sym) => sym,

    // Symbols come from the caller's own files. A server has no hosted library
    // server, and a missing symbol is reported by name rather than substituted.
    loadSymbol: async () => undefined,
    symbolIndex: async () => [],
    footprintIndex: async () => [],

    /** No canvas. The caller reads text; a picture would be a promise to draw. */
    snapshot: () => '',

    /**
     * ERC through this API. The engine's own path is `runErc`, which takes the
     * schematic directly; this exists because the interface requires it.
     */
    erc: () => [],

    undo: () => {
      void undo();
    },
  };

  const undo = (): boolean => {
    const prev = undoStack.pop();
    if (!prev) return false;
    redoStack.push(doc);
    doc = prev;
    return true;
  };

  return {
    frame,
    get doc() {
      return doc;
    },
    api,
    undo,
    redo: () => {
      const next = redoStack.pop();
      if (!next) return false;
      undoStack.push(doc);
      doc = next;
      return true;
    },
    undoDepth: () => undoStack.length,
  };
}
