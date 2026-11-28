// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
/**
 * When speculative work is worth doing.
 *
 * Each case here is a device that would have been given several megabytes of
 * editor chunks it may never open, and would have paid for them in the resource
 * that is actually scarce on it. The default is "do not prefetch", so the tests
 * are mostly about the signals that *enable* it -- a rule that quietly stopped
 * prefetching on desktop would be invisible until someone noticed editors were
 * slow to open.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

/** Replace `navigator` and `window.matchMedia` for one case. */
function device(opts: {
  deviceMemory?: number;
  saveData?: boolean;
  effectiveType?: string;
  coarse?: boolean;
  width?: number;
  noMatchMedia?: boolean;
}): void {
  vi.stubGlobal('navigator', {
    deviceMemory: opts.deviceMemory,
    connection: {
      saveData: opts.saveData,
      effectiveType: opts.effectiveType,
    },
  });
  vi.stubGlobal('window', {
    innerWidth: opts.width ?? 1600,
    matchMedia: opts.noMatchMedia
      ? undefined
      : (q: string) => ({ matches: q.includes('coarse') ? (opts.coarse ?? false) : false }),
  });
}

afterEach(() => vi.unstubAllGlobals());

describe('shouldPrefetchEditors', () => {
  const load = async () =>
    (await import('@vyzorix/designer/src/prefetch_policy.js')).shouldPrefetchEditors();

  it('prefetches on a desktop with plenty of everything', async () => {
    device({ deviceMemory: 8, width: 1600, coarse: false });
    expect(await load()).toBe(true);
  });

  it('does not prefetch on a low-memory device', async () => {
    device({ deviceMemory: 2, width: 1600, coarse: false });
    expect(await load()).toBe(false);
  });

  it('does not prefetch when the user asked to save data', async () => {
    device({ deviceMemory: 8, saveData: true, width: 1600, coarse: false });
    expect(await load()).toBe(false);
  });

  it('does not prefetch on a slow connection', async () => {
    device({ deviceMemory: 8, effectiveType: '3g', width: 1600, coarse: false });
    expect(await load()).toBe(false);
  });

  it('does not prefetch on a narrow touch device', async () => {
    device({ deviceMemory: 8, width: 390, coarse: true });
    expect(await load()).toBe(false);
  });

  it('prefetches for a touch laptop with a wide window', async () => {
    // A coarse pointer alone is not a phone: a Surface at 1400px is a desktop.
    device({ deviceMemory: 8, width: 1400, coarse: true });
    expect(await load()).toBe(true);
  });

  it('does not speculate where the fingerprint cannot be read', async () => {
    device({ deviceMemory: 8, noMatchMedia: true });
    expect(await load()).toBe(false);
  });
});
