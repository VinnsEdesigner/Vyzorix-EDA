// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
/**
 * The DRC backend registry, and the frame's choice between them.
 *
 * The interesting property is not that the server path works -- that is the
 * engine's job and its own tests cover it. It is that **the default is
 * unchanged**: a build with no server installed must run DRC on a worker,
 * exactly as before this feature existed. A regression there would be invisible
 * in production until someone without a server ran a check.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  drcRemoteRunner,
  setDrcRemoteRunner,
} from '@vyzorix/pcbnew/browser/drc_backend.js';

afterEach(() => setDrcRemoteRunner(null));

describe('DRC backend registry', () => {
  it('is empty by default, so DRC stays on this tab', () => {
    expect(drcRemoteRunner()).toBeNull();
  });

  it('returns what the host installed', async () => {
    const runner = vi.fn(async () => {});
    setDrcRemoteRunner(runner);
    expect(drcRemoteRunner()).toBe(runner);

    const hooks = { onPhase: () => {}, onProgress: () => {}, onViolation: () => {} };
    await drcRemoteRunner()!({} as never, hooks);
    expect(runner).toHaveBeenCalledTimes(1);
  });

  it('can be cleared again, restoring the worker path', () => {
    setDrcRemoteRunner(async () => {});
    expect(drcRemoteRunner()).not.toBeNull();
    setDrcRemoteRunner(null);
    expect(drcRemoteRunner()).toBeNull();
  });
});
