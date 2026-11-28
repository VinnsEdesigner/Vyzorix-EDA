// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
import type { ProjectSyncTransport } from '@vyzorix/eeschema/browser/project_sync_transport.js';
import { BroadcastChannelTransport } from './BroadcastChannelTransport.js';

/**
 * The live connection for a project.
 *
 * Today that is the same-browser channel, and it is the whole of live sync. It
 * was once a choice between this and a hosted-realtime transport, gated on a
 * project `uid`, a signed-in account and configured credentials — three
 * conditions read out of the project store and the auth session at every
 * connect. With that transport gone, so is every one of the gates: a transport
 * that is always the same one does not need to be chosen.
 *
 * Cross-device collaboration returns when a transport for the local daemon's
 * socket does; it will take its own connection details at that point rather
 * than inheriting a signature shaped around a service that no longer exists.
 *
 * Note what is still deliberate: this is decided here rather than inside a
 * transport, so the editor keeps working with no network, no account and no
 * configuration. That is requirement 9 in
 * docs/proposals/multiplayer-architecture.md — the app has to open and edit a
 * project just as well with the collaboration layer unavailable.
 */
export function createProjectSyncTransport(projectId: string): ProjectSyncTransport {
  return new BroadcastChannelTransport(projectId);
}
