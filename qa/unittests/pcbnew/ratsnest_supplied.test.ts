// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
/**
 * Supplied ratsnest lines, and what replaces what.
 *
 * The property worth pinning is the *default*: a panel with no supplied lines
 * must draw its connectivity graph's own, exactly as it always did. The supplied
 * path is only for a client that has an engine and asked it, and a regression
 * there would leave a board with no ratsnest and no error.
 */
import { describe, expect, it } from 'vitest';
import { RATSNEST_VIEW_ITEM } from '@vyzorix/pcbnew/ratsnest/ratsnest_view_item.js';
import type { CONNECTIVITY_DATA } from '@vyzorix/pcbnew/connectivity/connectivity_data.js';

/** The item only reads its data in `ViewDraw`; these tests never draw. */
const stubData = {} as CONNECTIVITY_DATA;

describe('RATSNEST_VIEW_ITEM supplied lines', () => {
  it('defaults to drawing the connectivity graph', () => {
    const item = new RATSNEST_VIEW_ITEM(stubData);
    expect(item.HasSuppliedLines()).toBe(false);
  });

  it('takes supplied lines and keeps them', () => {
    const item = new RATSNEST_VIEW_ITEM(stubData);
    item.SetSuppliedLines([
      { a: { x: 1, y: 2 }, b: { x: 3, y: 4 }, netCode: 7 },
      { a: { x: 5, y: 6 }, b: { x: 7, y: 8 }, netCode: 9 },
    ]);
    expect(item.HasSuppliedLines()).toBe(true);
  });

  it('takes an empty list as "nothing is unconnected", not "use the graph"', () => {
    // The distinction matters: a fully routed board has no ratsnest, and the
    // client must be able to say so. Null means "ask the connectivity instead".
    const item = new RATSNEST_VIEW_ITEM(stubData);
    item.SetSuppliedLines([]);
    expect(item.HasSuppliedLines()).toBe(true);
  });

  it('goes back to the graph when cleared', () => {
    const item = new RATSNEST_VIEW_ITEM(stubData);
    item.SetSuppliedLines([{ a: { x: 0, y: 0 }, b: { x: 1, y: 1 }, netCode: 1 }]);
    expect(item.HasSuppliedLines()).toBe(true);

    item.SetSuppliedLines(null);
    expect(item.HasSuppliedLines()).toBe(false);
  });

  it('copies the lines it is given', () => {
    // A caller that reuses its array (a poll, say) must not be able to change
    // what the item is drawing behind its back.
    const item = new RATSNEST_VIEW_ITEM(stubData);
    const lines = [{ a: { x: 0, y: 0 }, b: { x: 1, y: 1 }, netCode: 1 }];
    item.SetSuppliedLines(lines);
    lines.length = 0;
    lines.push({ a: { x: 9, y: 9 }, b: { x: 9, y: 9 }, netCode: 9 });

    const held = (item as unknown as { m_supplied: unknown[] }).m_supplied;
    expect(held).toHaveLength(1);
    expect((held[0] as { netCode: number }).netCode).toBe(1);
  });
});
