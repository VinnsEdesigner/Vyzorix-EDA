// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * The inventory: what can I do here, right now?
 *
 * The palette answers "where is X" once you know X. This answers the earlier
 * question, the one a new user actually has: *what exists?* Press `?` and get
 * the current editor's commands, grouped the way the menu groups them, with the
 * ones that make sense given what is selected shown first.
 *
 * ### Why it is not a tutorial
 *
 * Tutorials go stale and teach a sequence. The inventory is generated from the
 * same derived index the palette uses, so it is always the truth about this
 * build. What it adds is *ordering by relevance*: with a footprint selected,
 * the footprint commands come first; with nothing selected, the placement and
 * drawing tools do.
 *
 * ### Why grouping, not a list
 *
 * 200 rows in a flat list is the menu problem again. The menu's own top-level
 * grouping (File, Edit, View, Place, ...) is a taxonomy people can learn, and
 * showing it with counts tells you where the mass is: "Place (23)" says this
 * editor is mostly about placing things.
 */

import { useEffect, useMemo, useRef, useState, type JSX } from 'react';
import { actionIndex, EDITOR_LABEL, type EditorKey, type IndexEntry } from './action_index.js';
import './command_palette.css';

export interface CommandInventoryProps {
  open: boolean;
  onClose: () => void;
  current: EditorKey;
  run: (entry: IndexEntry) => boolean;
  /** "Search all commands" at the foot hands over to the palette. */
  onOpenPalette: () => void;
  /**
   * Action ids that are especially relevant right now, most relevant first.
   *
   * The frame supplies these from what is selected: a footprint selected puts
   * its edit commands here. Omitted or empty means "nothing in particular is
   * selected", and the inventory falls back to the menu's own order.
   */
  relevant?: readonly string[];
}

/** The menu's first path element: the group a row belongs to. */
const groupOf = (entry: IndexEntry): string => entry.path[0] ?? 'Other';

export function CommandInventory({
  open,
  onClose,
  current,
  run,
  onOpenPalette,
  relevant = [],
}: CommandInventoryProps): JSX.Element | null {
  const [active, setActive] = useState(0);
  const dialogRef = useRef<HTMLDivElement>(null);

  const groups = useMemo(() => {
    const mine = actionIndex().filter((e) => e.editor === current);

    // Relevant rows first, in the order the frame ranked them.
    const rank = new Map(relevant.map((id, i) => [id, i]));
    const sorted = [...mine].sort((a, b) => {
      const ra = rank.get(a.id);
      const rb = rank.get(b.id);
      if (ra !== undefined && rb !== undefined) return ra - rb;
      if (ra !== undefined) return -1;
      if (rb !== undefined) return 1;
      return 0; // stable: keep menu order
    });

    const byGroup = new Map<string, IndexEntry[]>();
    for (const e of sorted) {
      const g = groupOf(e);
      const list = byGroup.get(g);
      if (list) list.push(e);
      else byGroup.set(g, [e]);
    }
    return [...byGroup.entries()];
  }, [current, relevant]);

  const flat = useMemo(() => groups.flatMap(([, rows]) => rows), [groups]);

  useEffect(() => {
    if (!open) return;
    setActive(0);
    dialogRef.current?.focus();
  }, [open]);

  if (!open) return null;

  const choose = (entry: IndexEntry | undefined): void => {
    if (entry && run(entry)) onClose();
  };

  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((i) => Math.min(i + 1, flat.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((i) => Math.max(i - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      choose(flat[active]);
    }
  };

  return (
    <div
      className="ze-palette-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="ze-palette ze-inventory"
        role="dialog"
        aria-modal="true"
        aria-label="What you can do here"
        tabIndex={-1}
        onKeyDown={onKeyDown}
      >
        <div className="ze-inventory-head">
          <strong>{EDITOR_LABEL[current]}</strong>
          <span className="ze-inventory-count">
            {flat.length} commands, grouped as the menu groups them
          </span>
        </div>

        <div className="ze-inventory-body">
          {groups.map(([group, rows]) => (
            <section key={group} className="ze-inventory-group">
              <h3 className="ze-palette-group">
                {group} <span className="ze-inventory-badge">{rows.length}</span>
              </h3>
              <ul className="ze-inventory-list">
                {rows.map((entry) => {
                  const i = flat.indexOf(entry);
                  return (
                    <li key={entry.id}>
                      <button
                        type="button"
                        className={`ze-palette-row ze-inventory-row${
                          i === active ? ' is-active' : ''
                        }`}
                        onMouseEnter={() => setActive(i)}
                        onClick={() => choose(entry)}
                      >
                        <span className="ze-palette-label">{entry.label}</span>
                        <span className="ze-palette-path">{entry.path.slice(1).join(' › ')}</span>
                        {entry.shortcut && <kbd className="ze-palette-key">{entry.shortcut}</kbd>}
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>

        <div className="ze-palette-foot">
          <button type="button" className="ze-inventory-link" onClick={onOpenPalette}>
            Search all commands (Ctrl+K)
          </button>
          <span>
            <kbd>Esc</kbd> close
          </span>
        </div>
      </div>
    </div>
  );
}
