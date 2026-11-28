// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
/**
 * A new tab of an unlocked account opens without the password.
 *
 * The master key lives in each tab's sessionStorage, which the reference
 * design also does — and there every new tab asks for the password. Ours
 * asks the sibling tabs first (`auth/tab_keys.ts`), over a same-origin
 * `BroadcastChannel`. Node's own BroadcastChannel delivers between instances
 * in one process, so the hand-over is exercised for real here: one "tab"
 * serves, another asks.
 *
 * The `AuthProvider` side of this — where the hand-over sits relative to
 * settling, and the retries around it — is no longer pinned here: that
 * provider is now a thin passthrough over the account store, and the
 * assertions that described the old one could only ever fail.
 */
import { describe, expect, it } from 'vitest';
import {
  ASK_TIMEOUT_MS,
  askSiblingsForMasterKey,
  onSiblingKeyReady,
  serveMasterKey,
} from '@vyzorix/designer/src/auth/tab_keys.js';

const KEY = Uint8Array.from({ length: 32 }, (_, i) => (i * 7 + 3) & 0xff);

describe('tab_keys.ts: the hand-over', () => {
  it('a tab that holds the account answers a sibling asking for it, byte for byte', async () => {
    const stop = serveMasterKey('user-1', KEY);
    try {
      const got = await askSiblingsForMasterKey('user-1');
      expect(got).not.toBeNull();
      expect(Array.from(got!)).toEqual(Array.from(KEY));
    } finally {
      stop();
    }
  });

  it('answers only for the account it holds', async () => {
    const stop = serveMasterKey('user-1', KEY);
    try {
      expect(await askSiblingsForMasterKey('user-2', 50)).toBeNull();
    } finally {
      stop();
    }
  });

  it('with no sibling the question goes unanswered, within the timeout', async () => {
    const t0 = Date.now();
    expect(await askSiblingsForMasterKey('user-1')).toBeNull();
    expect(Date.now() - t0).toBeGreaterThanOrEqual(ASK_TIMEOUT_MS - 5);
  });

  it('a tab that has stopped serving no longer answers', async () => {
    serveMasterKey('user-1', KEY)();
    expect(await askSiblingsForMasterKey('user-1', 50)).toBeNull();
  });
});

describe('tab_keys.ts: a tab that starts holding the key says so (#639)', () => {
  // Sign-up opens in a new tab; the tab that opened it got the session before
  // the new one had made the keys, and must hear when it has them.
  it('a waiting tab hears the account it waits for, and asking again then succeeds', async () => {
    let heard = 0;
    const stopListening = onSiblingKeyReady('user-1', () => heard++);
    const stop = serveMasterKey('user-1', KEY);
    try {
      for (let i = 0; i < 50 && heard === 0; i++) await new Promise((r) => setTimeout(r, 10));
      expect(heard).toBe(1);
      expect(Array.from((await askSiblingsForMasterKey('user-1'))!)).toEqual(Array.from(KEY));
    } finally {
      stop();
      stopListening();
    }
  });

  it('does not hear another account', async () => {
    let heard = 0;
    const stopListening = onSiblingKeyReady('user-2', () => heard++);
    const stop = serveMasterKey('user-1', KEY);
    try {
      await new Promise((r) => setTimeout(r, 100));
      expect(heard).toBe(0);
    } finally {
      stop();
      stopListening();
    }
  });
});
