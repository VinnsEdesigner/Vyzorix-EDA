// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * Ctrl+K / Cmd+K opens the command palette; `?` opens the inventory.
 *
 * ### Why a capture-phase listener on `window`
 *
 * The editors install their own key handlers (`ui/menu_hotkeys.ts`,
 * `common/tool/`), and some of them `preventDefault()` broadly. A palette
 * binding has to win regardless of which frame is focused, or it works in the
 * schematic and silently does nothing in the PCB editor the moment that frame
 * grabs a key. Capture on `window` runs before any of them.
 *
 * ### Why these two keys
 *
 * Ctrl+K is the palette convention across editors (VS Code, Figma, Blender's
 * search) and collides with nothing in KiCad's own key map -- checked against
 * `ACTION_CATALOGUE`, no row claims it. `?` is unclaimed too, and it is the
 * natural "what can I do here" key.
 *
 * Both are ignored while a text field has focus, so typing `?` into a value box
 * types a question mark rather than opening a panel over your work.
 */

import { useEffect } from 'react';

/** True when the event target is somewhere the user is typing. */
function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}

export interface PaletteShortcuts {
  /** False for a frame that is mounted but hidden; it must not claim the key. */
  active?: boolean;
  openPalette: () => void;
  /** Omitted by a frame with no inventory panel. */
  openInventory?: () => void;
}

export function usePaletteShortcuts({
  active = true,
  openPalette,
  openInventory,
}: PaletteShortcuts): void {
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent): void => {
      const meta = e.ctrlKey || e.metaKey;
      if (meta && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        e.stopPropagation();
        openPalette();
        return;
      }
      // `?` is Shift+/ on most layouts, so the shifted form is the real key.
      if (e.key === '?' && !meta && !e.altKey && openInventory && !isTyping(e.target)) {
        e.preventDefault();
        e.stopPropagation();
        openInventory();
      }
    };
    window.addEventListener('keydown', onKey, { capture: true });
    return () => window.removeEventListener('keydown', onKey, { capture: true });
  }, [active, openPalette, openInventory]);
}
