// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * The command palette: type what you want, get told where it lives.
 *
 * ### Why this is the first thing to build
 *
 * The editors expose 205 runnable menu rows between them. A newcomer's problem
 * is not that the commands are missing, it is that finding one means knowing
 * which of eight menus KiCad filed it under. Search turns that into a lookup.
 *
 * ### Why it shows the path
 *
 * Every result carries its breadcrumb (`File › Export`). The palette is not
 * meant to replace the menus -- it is meant to *teach* them, so that the third
 * time you run Export Gerbers you have seen where it lives and can go straight
 * there next time. A palette that hid the path would leave you dependent on it.
 *
 * ### Scoping
 *
 * Results are grouped by editor and the current editor's group comes first, but
 * everything is searchable: half the time the thing you want is in the other
 * editor ("open the PCB editor" while in the schematic). Rows that belong to an
 * editor you are not in are still runnable only if a handler for them exists,
 * which is why the palette takes a single `run` callback and lets the frame
 * decide -- the same contract the menus use.
 */

import { useEffect, useMemo, useRef, useState, type JSX } from 'react';
import {
  actionIndex,
  EDITOR_LABEL,
  searchActions,
  type EditorKey,
  type IndexEntry,
} from './action_index.js';
import './command_palette.css';

/** Cap on rendered rows; a palette that scrolls forever is a palette you read. */
const MAX_ROWS = 60;

export interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  /**
   * A query to open with.
   *
   * Set by the first-run card, whose doors are pre-filled searches ("gerber").
   * Applied when the palette opens rather than continuously, so the user's own
   * typing is never overwritten by a stale prop.
   */
  seed?: string;
  /** The editor the palette was opened from; its group is listed first. */
  current: EditorKey;
  /**
   * Run an entry.
   *
   * The frame decides what an id means -- it already has the same dispatch the
   * menu rows use (`onTopAction` / `onToolSelect` / `onLeftToggle`). Returning
   * false means "this frame cannot run that", and the palette says so rather
   * than closing on a silent no-op.
   */
  run: (entry: IndexEntry) => boolean;
}

/** Split a haystack into matched and unmatched runs, for highlighting. */
function highlight(text: string, query: string): JSX.Element[] {
  const q = query.trim().toLowerCase().replace(/\s+/g, '');
  if (q === '') return [<span key="all">{text}</span>];

  const out: JSX.Element[] = [];
  let qi = 0;
  let run = '';
  let runMatched = false;

  const flush = (matched: boolean): void => {
    if (run === '') return;
    out.push(matched ? <mark key={out.length}>{run}</mark> : <span key={out.length}>{run}</span>);
    run = '';
  };

  for (const ch of text) {
    const isMatch = qi < q.length && ch.toLowerCase() === q[qi];
    if (isMatch) {
      if (!runMatched) flush(false);
      runMatched = true;
      run += ch;
      qi++;
    } else {
      if (runMatched) flush(true);
      runMatched = false;
      run += ch;
    }
  }
  flush(runMatched);
  return out;
}

export function CommandPalette({
  open,
  onClose,
  current,
  run,
  seed = '',
}: CommandPaletteProps): JSX.Element | null {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [note, setNote] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);

  const results = useMemo(() => {
    const hits = searchActions(query, actionIndex()).slice(0, MAX_ROWS);
    // The current editor's rows first, everything else after -- a stable
    // partition, so the order within each group is still the menu's own.
    const mine = hits.filter((h) => h.entry.editor === current);
    const rest = hits.filter((h) => h.entry.editor !== current);
    return [...mine, ...rest];
  }, [query, current]);

  // Reset when opened, so the palette never opens holding last time's search.
  useEffect(() => {
    if (!open) return;
    setQuery(seed);
    setActive(0);
    setNote(null);
    inputRef.current?.focus();
  }, [open, seed]);

  // Keep the active row in view as the selection moves.
  useEffect(() => {
    const list = listRef.current;
    const row = list?.children[active] as HTMLElement | undefined;
    row?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  if (!open) return null;

  const choose = (entry: IndexEntry | undefined): void => {
    if (!entry) return;
    if (run(entry)) {
      onClose();
    } else {
      setNote(`“${entry.label}” is not available in this editor.`);
    }
  };

  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((i) => Math.min(i + 1, results.length - 1));
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((i) => Math.max(i - 1, 0));
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      choose(results[active]?.entry);
    }
  };

  // A heading whenever the group changes.
  let lastEditor: EditorKey | null = null;

  return (
    <div
      className="ze-palette-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="ze-palette"
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        onKeyDown={onKeyDown}
      >
        <input
          ref={inputRef}
          className="ze-palette-input"
          type="text"
          value={query}
          placeholder="Search every command…"
          aria-label="Search commands"
          aria-controls="ze-palette-results"
          aria-activedescendant={results[active] ? `ze-palette-row-${active}` : undefined}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
            setNote(null);
          }}
        />

        <ul className="ze-palette-results" id="ze-palette-results" ref={listRef} role="listbox">
          {results.map((hit, i) => {
            const heading = hit.entry.editor !== lastEditor ? EDITOR_LABEL[hit.entry.editor] : null;
            lastEditor = hit.entry.editor;
            return (
              <li key={`${hit.entry.editor}:${hit.entry.id}`} role="presentation">
                {heading && (
                  <div className="ze-palette-group" role="presentation">
                    {heading}
                  </div>
                )}
                <div
                  id={`ze-palette-row-${i}`}
                  role="option"
                  aria-selected={i === active}
                  className={`ze-palette-row${i === active ? ' is-active' : ''}`}
                  onMouseEnter={() => setActive(i)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    choose(hit.entry);
                  }}
                >
                  <span className="ze-palette-label">{highlight(hit.entry.label, query)}</span>
                  <span className="ze-palette-path">{hit.entry.breadcrumb}</span>
                  {hit.entry.shortcut && (
                    <kbd className="ze-palette-key">{hit.entry.shortcut}</kbd>
                  )}
                </div>
              </li>
            );
          })}
          {results.length === 0 && (
            <li className="ze-palette-empty" role="presentation">
              Nothing matches “{query}”.
            </li>
          )}
        </ul>

        <div className="ze-palette-foot">
          {note ? (
            <span className="ze-palette-note">{note}</span>
          ) : (
            <>
              <span>
                <kbd>↑</kbd>
                <kbd>↓</kbd> move
              </span>
              <span>
                <kbd>Enter</kbd> run
              </span>
              <span>
                <kbd>Esc</kbd> close
              </span>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
