// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * Wayfinding, as one component an editor frame drops in.
 *
 * Three pieces, one mount:
 *
 *   - **Ctrl+K** — the command palette. Search every command; each result shows
 *     the menu path, so the palette teaches the menus rather than replacing
 *     them.
 *   - **?** — the inventory. Everything this editor can do, grouped the way the
 *     menu groups it, with what is relevant to the current selection first.
 *   - **The first-run card** — six doors into the palette, shown once per
 *     editor, dismissed for good (and dismissed by the first palette use).
 *
 * ### Why one component
 *
 * An editor frame should not have to know that there are three of these, what
 * order they mount in, or how their open/closed state interacts. It supplies
 * the two things only it knows -- which editor it is, and how to run an id --
 * and gets the whole wayfinding layer.
 *
 * ### Why the app layer and not the engines
 *
 * This lives in `designer/src/editors/shared/` because the dependency runs
 * `designer` -> `eeschema`/`pcbnew`, never the other way. Putting it in an
 * engine would invert that. The frames import it, which is the direction that
 * already exists.
 */

import { useCallback, useState, type JSX } from 'react';
import { CommandPalette } from './CommandPalette.js';
import { CommandInventory } from './CommandInventory.js';
import { FirstRunCard, markFirstRunSeen } from './FirstRunCard.js';
import { usePaletteShortcuts } from './usePaletteShortcuts.js';
import type { EditorKey, IndexEntry } from './action_index.js';

export interface WayfindingProps {
  editor: EditorKey;
  /**
   * Run an action id in this frame. The frame's own dispatcher -- the same one
   * its menu rows call -- so a palette entry and a menu row are one command.
   *
   * Returning `false` means the frame has no handler for that id; the palette
   * says so instead of closing on a silent no-op.
   */
  runAction: (id: string) => boolean;
  /**
   * Action ids that are especially relevant right now, for the inventory's
   * ordering. The frame derives these from the selection.
   */
  relevant?: readonly string[];
  /**
   * Whether this editor is the one on screen.
   *
   * Both editor frames stay mounted (App hides rather than unmounts them), so
   * without this every frame's shortcut hook answers Ctrl+K and two palettes
   * open -- which is exactly what happened: the inventory listed the
   * schematic's File group under the PCB editor's. A hidden frame must not
   * claim a global key.
   */
  active?: boolean;
}

export function Wayfinding({
  editor,
  runAction,
  relevant,
  active = true,
}: WayfindingProps): JSX.Element {
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [inventoryOpen, setInventoryOpen] = useState(false);
  /** A query the palette should open pre-filled with, from the first-run card. */
  const [seed, setSeed] = useState('');

  const run = useCallback(
    (entry: IndexEntry): boolean => {
      // A row belonging to another editor is not this frame's to run.
      if (entry.editor !== editor) return false;
      // Any successful use is evidence the user is finding their way; the card
      // has done its job and should not come back.
      markFirstRunSeen(editor);
      return runAction(entry.id);
    },
    [editor, runAction],
  );

  usePaletteShortcuts({
    active,
    openPalette: () => {
      setSeed('');
      setPaletteOpen(true);
    },
    openInventory: () => setInventoryOpen(true),
  });

  return (
    <>
      <CommandPalette
        open={paletteOpen}
        seed={seed}
        onClose={() => setPaletteOpen(false)}
        current={editor}
        run={run}
      />
      <CommandInventory
        open={inventoryOpen}
        onClose={() => setInventoryOpen(false)}
        current={editor}
        run={run}
        relevant={relevant}
        onOpenPalette={() => {
          setInventoryOpen(false);
          setSeed('');
          setPaletteOpen(true);
        }}
      />
      <FirstRunCard
        editor={editor}
        onSearch={(query) => {
          setSeed(query);
          setPaletteOpen(true);
        }}
        onShowAll={() => {
          setInventoryOpen(true);
        }}
      />
    </>
  );
}
