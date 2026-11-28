// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
/**
 * The action index, checked against the real menu bars.
 *
 * These tests exist because the index is *derived*: its correctness is not a
 * property of `action_index.ts` but of the menu builders it reads. A menu row
 * that loses its id, or a builder that changes shape, has to fail here rather
 * than in the palette where a user would find it.
 *
 * The search tests are written the way a person would type, not the way the
 * label is spelled -- "autoroute" for *Specctra DSN*, "bill of materials" for
 * *BOM*. Those are the cases the keyword table exists for.
 */
import { describe, expect, it } from 'vitest';
import {
  actionIndex,
  fuzzyScore,
  searchActions,
  type IndexEntry,
} from '@vyzorix/designer/src/editors/shared/action_index.js';

const index = actionIndex();

const find = (query: string): IndexEntry[] => searchActions(query, index).map((h) => h.entry);
const idsFor = (query: string): string[] => find(query).map((e) => e.id);

describe('action index', () => {
  it('covers every editor with the rows that can actually run', () => {
    const byEditor = new Map<string, number>();
    for (const e of index) byEditor.set(e.editor, (byEditor.get(e.editor) ?? 0) + 1);

    // The PCB editor is the biggest menu; the schematic next. Exact numbers are
    // not the point -- a collapse to a handful would be.
    expect(byEditor.get('pcb') ?? 0).toBeGreaterThan(100);
    expect(byEditor.get('sch') ?? 0).toBeGreaterThan(60);
    expect(byEditor.get('fp') ?? 0).toBeGreaterThan(20);
  });

  it('gives every entry an id, a label and a breadcrumb naming its menu', () => {
    for (const e of index) {
      expect(e.id, 'id').toBeTruthy();
      expect(e.label, `label for ${e.id}`).toBeTruthy();
      expect(e.path.length, `path for ${e.id}`).toBeGreaterThan(0);
      expect(e.breadcrumb.endsWith(e.label), `breadcrumb for ${e.id}`).toBe(true);
    }
  });

  it('has no duplicate ids within one editor', () => {
    const seen = new Map<string, string>();
    for (const e of index) {
      const key = `${e.editor}:${e.id}`;
      expect(seen.has(key), `duplicate ${key} (${seen.get(key)} vs ${e.breadcrumb})`).toBe(false);
      seen.set(key, e.breadcrumb);
    }
  });

  it('records the menu path, so the palette can teach where a row lives', () => {
    const save = index.find((e) => e.editor === 'pcb' && e.id === 'save');
    expect(save?.path).toEqual(['File']);
    expect(save?.shortcut).toBe('Ctrl+S');

    const dsn = index.find((e) => e.id === 'exportSpecctraDSN');
    expect(dsn?.path).toEqual(['File', 'Export']);
  });
});

describe('search by what a person would type', () => {
  it('finds the autorouter by name, though no label says "autoroute"', () => {
    expect(idsFor('autoroute')).toContain('exportSpecctraDSN');
  });

  it('finds the bill of materials', () => {
    const hits = idsFor('bill of materials');
    expect(hits.length).toBeGreaterThan(0);
  });

  it('finds DRC and ERC by their acronyms', () => {
    expect(idsFor('drc').length).toBeGreaterThan(0);
    expect(idsFor('erc').length).toBeGreaterThan(0);
  });

  it('finds layer setup under "stackup"', () => {
    expect(idsFor('stackup')).toContain('boardSetup');
  });

  it('finds Save from a prefix', () => {
    const first = find('sav')[0];
    expect(first?.label.toLowerCase()).toContain('sav');
  });

  it('returns nothing for a query that matches nothing', () => {
    expect(find('zzzzqqqq')).toHaveLength(0);
  });

  it('ranks a whole-label match above a scattered one', () => {
    const hits = searchActions('save', index);
    expect(hits.length).toBeGreaterThan(1);
    // The exact-ish label wins.
    expect(hits[0]!.entry.label.toLowerCase()).toContain('save');
    // And scores ascend.
    for (let i = 1; i < hits.length; i++) {
      expect(hits[i]!.score).toBeGreaterThanOrEqual(hits[i - 1]!.score);
    }
  });

  it('is empty-query-safe: an empty search lists everything', () => {
    expect(searchActions('', index)).toHaveLength(index.length);
  });
});

describe('fuzzyScore', () => {
  it('matches a subsequence in order', () => {
    expect(fuzzyScore('svcp', 'Save a Copy')).not.toBeNull();
  });

  it('rejects characters out of order', () => {
    expect(fuzzyScore('p cvs', 'Save a Copy')).toBeNull();
  });

  it('prefers adjacent hits to scattered ones', () => {
    const adjacent = fuzzyScore('save', 'Save')!;
    const scattered = fuzzyScore('save', 'Some A Very Early thing')!;
    expect(adjacent).toBeLessThan(scattered);
  });
});
