// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * The first-run card: a starting vocabulary for an editor.
 *
 * ### What it is for
 *
 * Opening the PCB editor for the first time shows a menu bar with eight
 * headings and 200 rows. Nothing is broken, but nothing says *what this editor
 * is for*. This card says it in six lines, and each line is a door into the
 * palette pre-filled with the search that opens the right group.
 *
 * ### What it deliberately is not
 *
 * Not a tour, not a wizard, no coach marks, no sequence to click through. A
 * tour teaches one path through a tool that has hundreds; it is obsolete the
 * moment the user wants something the tour did not cover. A vocabulary -- the
 * eight things this editor does -- is what stays useful.
 *
 * ### Why it goes away
 *
 * Shown once per editor, dismissed for good, and also dismissed by the first
 * successful palette use. A returning user does not need it, and a card that
 * cannot be got rid of is worse than no card.
 */

import { useEffect, useState, type JSX } from 'react';
import { _ } from '@vyzorix/wx/translation.js';
import type { EditorKey } from './action_index.js';
import './first_run.css';

const STORAGE_PREFIX = 'vyzorix.firstRun.';

/** The six things each editor is for, and the search that finds them. */
interface Starter {
  label: string;
  /** Pre-fills the palette with this. */
  query: string;
}

const STARTERS: Readonly<Record<EditorKey, readonly Starter[]>> = {
  pcb: [
    { label: 'Place a footprint', query: 'place footprint' },
    { label: 'Draw a track', query: 'route track' },
    { label: 'Define the board outline', query: 'board outline' },
    { label: 'Set up layers and stackup', query: 'stackup' },
    { label: 'Check the design (DRC)', query: 'drc' },
    { label: 'Export Gerbers to manufacture', query: 'gerber' },
  ],
  sch: [
    { label: 'Place a symbol', query: 'place symbol' },
    { label: 'Draw a wire', query: 'wire' },
    { label: 'Add a label', query: 'label' },
    { label: 'Create a hierarchical sheet', query: 'sheet' },
    { label: 'Check the design (ERC)', query: 'erc' },
    { label: 'Export a netlist', query: 'netlist' },
  ],
  fp: [
    { label: 'Place a pad', query: 'pad' },
    { label: 'Draw on the silkscreen', query: 'silkscreen' },
    { label: 'Set the courtyard', query: 'courtyard' },
    { label: 'Edit footprint properties', query: 'properties' },
    { label: 'Run the footprint checker', query: 'checker' },
    { label: 'Save to a library', query: 'save' },
  ],
};

const EDITOR_TITLE: Readonly<Record<EditorKey, string>> = {
  pcb: 'PCB Editor',
  sch: 'Schematic Editor',
  fp: 'Footprint Editor',
};

/** Mark an editor's card as seen. Called on dismiss and on first palette use. */
export function markFirstRunSeen(editor: EditorKey): void {
  try {
    localStorage.setItem(`${STORAGE_PREFIX}${editor}`, '1');
  } catch {
    // Private window or storage blocked: the card reappears next time, which is
    // the least-bad failure for a thing that is only advice.
  }
}

function firstRunSeen(editor: EditorKey): boolean {
  try {
    return localStorage.getItem(`${STORAGE_PREFIX}${editor}`) === '1';
  } catch {
    return true; // cannot remember, so do not nag
  }
}

export interface FirstRunCardProps {
  editor: EditorKey;
  /** Open the palette with this query. */
  onSearch: (query: string) => void;
  onShowAll: () => void;
}

export function FirstRunCard({
  editor,
  onSearch,
  onShowAll,
}: FirstRunCardProps): JSX.Element | null {
  const [visible, setVisible] = useState(false);

  // Read storage after mount: doing it during render makes the first paint
  // differ between the server-less render and the hydrated one.
  useEffect(() => {
    setVisible(!firstRunSeen(editor));
  }, [editor]);

  if (!visible) return null;

  const dismiss = (): void => {
    markFirstRunSeen(editor);
    setVisible(false);
  };

  return (
    <aside
      className="ze-firstrun"
      role="complementary"
      aria-label={`Getting started in the ${EDITOR_TITLE[editor]}`}
    >
      <header className="ze-firstrun-head">
        <strong>{EDITOR_TITLE[editor]}</strong>
        <button type="button" className="ze-firstrun-close" onClick={dismiss} aria-label="Dismiss">
          ×
        </button>
      </header>

      <p className="ze-firstrun-lede">{_('You can:')}</p>

      <ul className="ze-firstrun-list">
        {STARTERS[editor].map((s) => (
          <li key={s.query}>
            <button
              type="button"
              className="ze-firstrun-item"
              onClick={() => {
                onSearch(s.query);
                dismiss();
              }}
            >
              {s.label}
            </button>
          </li>
        ))}
      </ul>

      <footer className="ze-firstrun-foot">
        <button type="button" className="ze-firstrun-all" onClick={onShowAll}>
          {_('Show every command')}
        </button>
        <span className="ze-firstrun-hint">
          <kbd>Ctrl</kbd>+<kbd>K</kbd> {_('to search')} · <kbd>?</kbd> {_('for everything')}
        </span>
      </footer>
    </aside>
  );
}
