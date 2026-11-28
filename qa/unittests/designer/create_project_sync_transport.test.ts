// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
/**
 * Which transport a project gets, and — the point of this file — that getting
 * one never depends on the cloud being reachable.
 *
 * Requirement 9 in docs/proposals/multiplayer-architecture.md is that the app
 * opens and edits a project just as well with the collaboration layer
 * unavailable. The factory is the only place that can break it, because it is
 * the only place that chooses.
 *
 * This file used to enumerate the hosted transport's gating conditions — configured,
 * signed in, project synced — and asserted that the cross-device transport was
 * only reached when all three held. That transport was removed with the hosted
 * service, so the interesting property narrowed to the one that still bites: the
 * factory takes a project name and nothing else, and asks the network for
 * nothing. The assertions below are written so that reintroducing a gate shows
 * up here rather than after a support ticket.
 */
import { describe, expect, it } from 'vitest';
import { createProjectSyncTransport } from '@vyzorix/designer/src/sync/createProjectSyncTransport.js';
import { BroadcastChannelTransport } from '@vyzorix/designer/src/sync/BroadcastChannelTransport.js';

describe('the same-browser transport is the floor, not the failure case', () => {
  it('hands back BroadcastChannel for an ordinary project name', () => {
    expect(createProjectSyncTransport('proj')).toBeInstanceOf(BroadcastChannelTransport);
  });

  it('scopes the channel to the project, so a second tab of the same project hears it', async () => {
    // The observable form of "the channel is named after the project": two
    // transports built for the same project can pass a message, and one built
    // for a different project cannot. Testing the name directly would mean
    // reaching into a protected field; this is what the name is for.
    const a = createProjectSyncTransport('proj');
    const b = createProjectSyncTransport('proj');
    const other = createProjectSyncTransport('other');

    const heardByB: unknown[] = [];
    const heardByOther: unknown[] = [];
    b.onMessage((payload) => heardByB.push(payload));
    other.onMessage((payload) => heardByOther.push(payload));

    a.connect('schematic', null, { displayName: 'a' });
    b.connect('schematic', null, { displayName: 'b' });
    other.connect('schematic', null, { displayName: 'c' });

    a.publish({ kind: 'presence', peers: [] } as never);
    await new Promise((r) => setTimeout(r, 30));

    expect(heardByB.length).toBeGreaterThan(0);
    expect(heardByOther).toEqual([]);

    a.disconnect();
    b.disconnect();
    other.disconnect();
  });

  it('takes no identity argument, so it cannot gate on one', () => {
    // A pin on the signature itself. If a future transport needs connection
    // details it should take them explicitly; what it should not do is quietly
    // grow an optional `{ uid, userId }` that makes sync conditional again.
    expect(createProjectSyncTransport.length).toBe(1);
  });
});
