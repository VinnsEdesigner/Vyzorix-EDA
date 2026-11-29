// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
/**
 * `SqliteCloudBackend` against a real `node:sqlite` database on disk.
 *
 * The store above this backend is already covered by
 * `qa/unittests/designer/cloud_store.test.ts` against a failing transport; what
 * that cannot check is whether *this* implementation keeps the four guarantees
 * the interface promises, because those live in SQL. So each test here names
 * one and proves it:
 *
 *   - a create lands once and a second create under the same uid does not,
 *   - a commit at a stale base returns null and changes nothing,
 *   - a commit at the current base bumps `version` by exactly one and is the
 *     only thing that stamps `updated_at`,
 *   - a project shared by invitation is visible to the member and to nobody
 *     else.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NodeSqlDriver } from '@vyzorix/designer/src/cloud/nodeSqlDriver.js';
import { SqliteCloudBackend } from '@vyzorix/designer/src/cloud/sqliteBackend.js';
import type { ProjectRow } from '@vyzorix/designer/src/cloud/backend.js';

const ALICE = { id: 'user-alice', email: 'alice@example.test' };
const BOB = { id: 'user-bob', email: 'bob@example.test' };

let dir: string;
let driver: NodeSqlDriver;
let backend: SqliteCloudBackend;

const newRow = (uid: string, id: string, name: string): ProjectRow & { user_id: string } => ({
  id,
  uid,
  user_id: ALICE.id,
  name,
  created_at: '',
  updated_at: '',
  files: [{ name: 'board.kicad_pcb', hash: 'h1', size: 12 }],
});

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'vyzorix-sqlite-'));
  driver = new NodeSqlDriver(join(dir, 'test.db'));
  backend = new SqliteCloudBackend(driver);
  await backend.migrate();
});

afterAll(() => {
  driver.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('SqliteCloudBackend', () => {
  it('creates a project once, and refuses a second create under the same uid', async () => {
    backend.setUser(ALICE);

    expect(await backend.commitProject(newRow('p-1', 'local-1', 'Blinky'), 0)).toBe(1);
    // A second device creating the same project must not overwrite the first.
    expect(await backend.commitProject(newRow('p-1', 'local-1', 'Other'), 0)).toBeNull();

    const row = await backend.getProject('local-1', 'p-1');
    expect(row?.name).toBe('Blinky');
    expect(row?.version).toBe(1);
  });

  it('bumps version by one per landed commit and stamps updated_at itself', async () => {
    backend.setUser(ALICE);
    const before = await backend.getProject('local-1', 'p-1');
    expect(before).not.toBeNull();

    const next = await backend.commitProject(
      { ...newRow('p-1', 'local-1', 'Blinky v2'), created_at: before!.created_at },
      before!.version!,
    );
    expect(next).toBe(2);

    const after = await backend.getProject('local-1', 'p-1');
    expect(after?.version).toBe(2);
    expect(after?.name).toBe('Blinky v2');
    expect(after?.updated_at).not.toBe(before?.updated_at);
  });

  it('returns null for a stale base and leaves the row alone', async () => {
    backend.setUser(ALICE);
    // base 1 is stale: the row is at 2.
    const out = await backend.commitProject(newRow('p-1', 'local-1', 'Stale'), 1);
    expect(out).toBeNull();

    const row = await backend.getProject('local-1', 'p-1');
    expect(row?.name).toBe('Blinky v2');
    expect(row?.version).toBe(2);
  });

  it('shares a project by invitation with the member and nobody else', async () => {
    backend.setUser(ALICE);
    await backend.inviteByEmail('p-1', 'bob@example.test', 'editor');
    const pending = await backend.pendingInvites('p-1');
    expect(pending).toHaveLength(1);
    const token = pending[0]!.token;

    // Before redeeming, Bob sees nothing.
    backend.setUser(BOB);
    expect(await backend.listProjects()).toHaveLength(0);

    const joined = await backend.redeemInvite(token);
    expect(joined).toEqual({ project_uid: 'p-1', role: 'editor' });

    const visible = await backend.listProjects();
    expect(visible.map((p) => p.uid)).toEqual(['p-1']);
    expect(await backend.getProject('local-1', 'p-1')).not.toBeNull();

    // And a third user still sees nothing.
    backend.setUser({ id: 'user-carol', email: 'carol@example.test' });
    expect(await backend.listProjects()).toHaveLength(0);
  });

  it('round-trips an object and lists it by prefix', async () => {
    backend.setUser(ALICE);
    const bytes = new Uint8Array([1, 2, 3, 4, 5]);
    await backend.putObject('user-alice/blobs/abc', bytes);

    expect(await backend.hasObject('user-alice/blobs/abc')).toBe(true);
    expect(Array.from(await backend.getObject('user-alice/blobs/abc'))).toEqual([1, 2, 3, 4, 5]);
    expect(await backend.listObjects('user-alice/blobs/')).toEqual(['user-alice/blobs/abc']);

    await backend.removeObjects(['user-alice/blobs/abc']);
    expect(await backend.hasObject('user-alice/blobs/abc')).toBe(false);
  });

  it('stores a project key opaquely and hands it back to its owner', async () => {
    backend.setUser(ALICE);
    await backend.putProjectKey('p-1', ALICE.id, 'BASE64CIPHER', 'master');

    expect(await backend.getProjectKey('p-1')).toEqual({
      enc_key: 'BASE64CIPHER',
      how: 'master',
    });

    // Bob has no key of his own to this project.
    backend.setUser(BOB);
    expect(await backend.getProjectKey('p-1')).toBeNull();
  });

  it('deletes a project and everything hanging off it', async () => {
    backend.setUser(ALICE);
    await backend.commitProject(newRow('p-del', 'local-del', 'Temp'), 0);
    await backend.putProjectKey('p-del', ALICE.id, 'K', 'master');

    await backend.deleteProject('local-del');

    expect(await backend.getProject('local-del', 'p-del')).toBeNull();
    expect(await backend.getProjectKey('p-del')).toBeNull();
  });
});
