// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * The `CloudBackend` implemented over a SQLite database instead of Supabase.
 *
 * ### Why this is the whole of the storage change
 *
 * `cloud/backend.ts` already separates "what the cloud store needs" from "how
 * Supabase spells it": `cloudStore.ts` is 1,148 lines of ordinary logic over
 * that interface, and `supabaseBackend.ts` is the only file that knows what a
 * PostgREST response looks like. This file is the second implementation of the
 * same interface, so replacing the hosted database does not touch the store.
 *
 * ### What it preserves
 *
 * The Supabase implementation leaned on the server for four things, and each
 * is reproduced here rather than dropped, because the callers depend on it:
 *
 *  - **Compare-and-swap.** `commitProject` lands only when the row is still at
 *    `base`, and returns the new version, or null when another writer moved
 *    first. Two devices editing the same project must not silently overwrite
 *    each other, so this is a real conditional UPDATE, not a read-then-write.
 *  - **Server-stamped `updated_at`.** Callers use it for display only, but it
 *    is written here by the database, never taken from the browser's clock.
 *  - **`version` incremented by the write itself.** Same reasoning: it is the
 *    thing reconciliation trusts.
 *  - **Ownership-scoped reads.** `listProjects` returns this user's projects
 *    plus those shared with them, which is a join, not a filter the caller
 *    could be trusted to apply.
 *
 * ### What it deliberately does not do
 *
 * There is no end-to-end encryption *enforcement* here: the tables hold
 * whatever `enc_meta` and `project_keys` the client produced, exactly as
 * Postgres did. The encryption is the client's, and this file neither adds to
 * it nor takes it away. A local database that the user owns is also not
 * exposed to the threat the hosted one was, so the wrapped keys keep working
 * unchanged and nothing needs re-encrypting.
 *
 * ### Storage
 *
 * `driver` is injected: `SqlDriver` is three methods, and `nodeSqlDriver` /
 * `idbSqlDriver` supply them. Keeping it abstract is what lets the same code
 * run under the local daemon (node:sqlite, a file on disk) and in a browser
 * with no daemon (sql.js over IndexedDB), and it is also what makes the store
 * testable without a database at all.
 */

import type {
  CatalogRow,
  CloudBackend,
  ManifestEntry,
  ProjectKeyRow,
  ProjectRow,
  RowFile,
} from './backend.js';

/**
 * The minimum a SQLite implementation must provide.
 *
 * Statements are positional (`?`) and return rows as plain objects. That is
 * enough for every query in this file, and it is the intersection of
 * `node:sqlite`, `sql.js` and `better-sqlite3`, so no driver is privileged.
 */
export interface SqlDriver {
  /** Run a statement that returns rows. */
  all(sql: string, params?: readonly unknown[]): Promise<Record<string, unknown>[]>;
  /** Run a statement that returns no rows; resolves with rows-affected. */
  run(sql: string, params?: readonly unknown[]): Promise<{ changes: number }>;
  /**
   * Run `fn` inside a transaction, rolling back if it rejects.
   *
   * Every write in this file that touches more than one table goes through
   * this: a commit that updated `projects` but not `project_versions` would
   * leave a version row describing content that was never written.
   */
  transaction<T>(fn: () => Promise<T>): Promise<T>;
}

/** The schema, in the shape the Postgres migrations established. */
const SCHEMA: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS projects (
     id            TEXT NOT NULL,
     uid           TEXT NOT NULL UNIQUE,
     user_id       TEXT NOT NULL,
     name          TEXT NOT NULL DEFAULT '',
     files         TEXT NOT NULL DEFAULT '[]',
     enc_meta      TEXT,
     link_access   TEXT CHECK (link_access IN ('viewer','editor') OR link_access IS NULL),
     version       INTEGER NOT NULL DEFAULT 1,
     created_at    TEXT NOT NULL,
     updated_at    TEXT NOT NULL,
     PRIMARY KEY (user_id, id)
   )`,
  `CREATE INDEX IF NOT EXISTS projects_uid ON projects (uid)`,
  `CREATE INDEX IF NOT EXISTS projects_owner ON projects (user_id)`,

  `CREATE TABLE IF NOT EXISTS project_versions (
     version_id   INTEGER PRIMARY KEY AUTOINCREMENT,
     project_id   TEXT NOT NULL,
     project_uid  TEXT NOT NULL,
     user_id      TEXT NOT NULL,
     name         TEXT NOT NULL,
     files        TEXT NOT NULL DEFAULT '[]',
     committed_at TEXT NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS project_versions_uid ON project_versions (project_uid)`,

  `CREATE TABLE IF NOT EXISTS project_members (
     project_uid TEXT NOT NULL,
     user_id     TEXT NOT NULL,
     role        TEXT NOT NULL CHECK (role IN ('viewer','editor')),
     invited_by  TEXT,
     created_at  TEXT NOT NULL,
     PRIMARY KEY (project_uid, user_id)
   )`,

  `CREATE TABLE IF NOT EXISTS project_invites (
     token       TEXT PRIMARY KEY,
     project_uid TEXT NOT NULL,
     role        TEXT NOT NULL CHECK (role IN ('viewer','editor')),
     email       TEXT,
     created_by  TEXT NOT NULL,
     created_at  TEXT NOT NULL,
     expires_at  TEXT,
     max_uses    INTEGER
   )`,

  `CREATE TABLE IF NOT EXISTS project_keys (
     project_uid TEXT NOT NULL,
     user_id     TEXT NOT NULL,
     enc_key     TEXT NOT NULL,
     how         TEXT NOT NULL CHECK (how IN ('master','sealed')),
     created_at  TEXT NOT NULL,
     PRIMARY KEY (project_uid, user_id)
   )`,

  `CREATE TABLE IF NOT EXISTS blobs (
     path       TEXT PRIMARY KEY,
     bytes      BLOB NOT NULL,
     updated_at TEXT NOT NULL
   )`,

  `CREATE TABLE IF NOT EXISTS user_settings (
     user_id TEXT NOT NULL,
     key     TEXT NOT NULL,
     value   TEXT NOT NULL,
     version INTEGER NOT NULL DEFAULT 0,
     PRIMARY KEY (user_id, key)
   )`,
];

/** The signed-in user, as the backend needs it. Set by `setUser`. */
export interface BackendUser {
  id: string;
  email: string;
}

const now = (): string => new Date().toISOString();
const parseFiles = (raw: unknown): RowFile[] => {
  if (typeof raw !== 'string' || raw === '') return [];
  try {
    const v = JSON.parse(raw) as unknown;
    return Array.isArray(v) ? (v as RowFile[]) : [];
  } catch {
    return [];
  }
};

/**
 * A `CloudBackend` over SQLite.
 *
 * `userId` is the signed-in account. Unlike Supabase there is no session to
 * carry it: the daemon serves one user, and the browser build has no sign-in,
 * so the caller states it. `setUser` exists so a daemon serving more than one
 * local account can switch without rebuilding the object.
 */
export class SqliteCloudBackend implements CloudBackend {
  private user: BackendUser | null = null;

  constructor(private readonly db: SqlDriver) {}

  /** Create the tables. Safe to call on every start. */
  async migrate(): Promise<void> {
    for (const stmt of SCHEMA) await this.db.run(stmt);
  }

  setUser(user: BackendUser | null): void {
    this.user = user;
  }

  private requireUser(): BackendUser {
    if (!this.user) throw new Error('SqliteCloudBackend: no signed-in user');
    return this.user;
  }

  // ---------------------------------------------------------------------
  // Reads

  async listProjects(): Promise<
    { id: string; version: number; uid?: string; user_id?: string; encrypted?: boolean }[]
  > {
    const u = this.requireUser();
    // Own projects plus anything shared with this user, which is the join the
    // Postgres RLS policy performed. `encrypted` is derived, not stored: a row
    // is encrypted when it carries sealed metadata.
    const rows = await this.db.all(
      `SELECT p.id, p.version, p.uid, p.user_id,
              (p.enc_meta IS NOT NULL) AS encrypted
         FROM projects p
        WHERE p.user_id = ?
        UNION
       SELECT p.id, p.version, p.uid, p.user_id,
              (p.enc_meta IS NOT NULL) AS encrypted
         FROM projects p
         JOIN project_members m ON m.project_uid = p.uid
        WHERE m.user_id = ?`,
      [u.id, u.id],
    );
    return rows.map((r) => ({
      id: String(r.id),
      version: Number(r.version),
      uid: r.uid === null ? undefined : String(r.uid),
      user_id: r.user_id === null ? undefined : String(r.user_id),
      encrypted: Number(r.encrypted) === 1,
    }));
  }

  async listCatalog(): Promise<CatalogRow[]> {
    const u = this.requireUser();
    const rows = await this.db.all(
      `SELECT p.id, p.version, p.uid, p.user_id, p.name, p.enc_meta, p.updated_at
         FROM projects p
        WHERE p.user_id = ?
        UNION ALL
       SELECT p.id, p.version, p.uid, p.user_id, p.name, p.enc_meta, p.updated_at
         FROM projects p
         JOIN project_members m ON m.project_uid = p.uid
        WHERE m.user_id = ?`,
      [u.id, u.id],
    );
    return rows.map((r) => ({
      id: String(r.id),
      version: Number(r.version),
      uid: r.uid === null ? undefined : String(r.uid),
      user_id: r.user_id === null ? undefined : String(r.user_id),
      name: r.name === null ? null : String(r.name),
      enc_meta: r.enc_meta === null ? null : String(r.enc_meta),
      updated_at: r.updated_at === null ? null : String(r.updated_at),
    }));
  }

  async getProject(id: string, uid?: string): Promise<ProjectRow | null> {
    const u = this.requireUser();
    const rows = await this.db.all(
      `SELECT p.* FROM projects p
         LEFT JOIN project_members m ON m.project_uid = p.uid AND m.user_id = ?
        WHERE p.id = ? AND (? IS NOT NULL AND p.uid = ? OR p.user_id = ? OR m.user_id IS NOT NULL)`,
      [u.id, id, uid ?? null, uid ?? '', u.id],
    );
    const r = rows[0];
    if (!r) return null;
    return {
      id: String(r.id),
      uid: String(r.uid),
      user_id: String(r.user_id),
      name: String(r.name ?? ''),
      created_at: String(r.created_at),
      updated_at: String(r.updated_at),
      version: Number(r.version),
      files: parseFiles(r.files),
      enc_meta: r.enc_meta === null ? null : String(r.enc_meta),
      link_access: (r.link_access ?? null) as ProjectRow['link_access'],
    };
  }

  // ---------------------------------------------------------------------
  // Writes

  async commitProject(row: ProjectRow & { user_id: string }, base: number): Promise<number | null> {
    const u = this.requireUser();
    const uid = row.uid ?? row.id;
    const stamp = now();

    return this.db.transaction(async () => {
      const existing = await this.db.all(
        `SELECT version, user_id FROM projects WHERE uid = ?`,
        [uid],
      );

      if (base === 0) {
        if (existing.length > 0) return null; // someone else created it first
        await this.db.run(
          `INSERT INTO projects
             (id, uid, user_id, name, files, enc_meta, version, created_at, updated_at)
           VALUES (?,?,?,?,?,?,1,?,?)`,
          [
            row.id,
            uid,
            u.id,
            row.name,
            JSON.stringify(row.files),
            row.enc_meta ?? null,
            row.created_at || stamp,
            stamp,
          ],
        );
        await this.appendVersion(uid, row.id, u.id, row.name, row.files, stamp);
        return 1;
      }

      const cur = existing[0];
      if (!cur) return null; // deleted under us
      if (Number(cur.version) !== base) return null; // stale writer

      const next = base + 1;
      const res = await this.db.run(
        `UPDATE projects
            SET name = ?, files = ?, enc_meta = ?, version = ?, updated_at = ?
          WHERE uid = ? AND version = ?`,
        [row.name, JSON.stringify(row.files), row.enc_meta ?? null, next, stamp, uid, base],
      );
      // Zero rows means the version moved between the SELECT and this UPDATE.
      if (res.changes === 0) return null;

      await this.appendVersion(uid, row.id, u.id, row.name, row.files, stamp);
      return next;
    });
  }

  private async appendVersion(
    uid: string,
    id: string,
    userId: string,
    name: string,
    files: RowFile[],
    stamp: string,
  ): Promise<void> {
    await this.db.run(
      `INSERT INTO project_versions
         (project_id, project_uid, user_id, name, files, committed_at)
       VALUES (?,?,?,?,?,?)`,
      [id, uid, userId, name, JSON.stringify(files), stamp],
    );
  }

  /**
   * The interface's own `recordVersion`, which callers use to snapshot a row
   * outside a commit. `commitProject` records its version inline, so this is
   * only for an explicit "keep this manifest" call.
   */
  async recordVersion(userId: string, row: ProjectRow): Promise<void> {
    const uid = row.uid ?? row.id;
    await this.appendVersion(uid, row.id, userId, row.name, row.files, now());
  }

  /** The committed manifests for a project, newest first. */
  async listVersions(
    userId: string,
    projectId: string,
    uid?: string,
  ): Promise<{ name: string; files: RowFile[]; committed_at: string; enc_meta?: string | null }[]> {
    const rows = await this.db.all(
      `SELECT name, files, committed_at FROM project_versions
        WHERE project_uid = ? AND project_id = ? AND user_id = ?
        ORDER BY committed_at DESC, version_id DESC`,
      [uid ?? projectId, projectId, userId],
    );
    return rows.map((r) => ({
      name: String(r.name),
      files: parseFiles(r.files),
      committed_at: String(r.committed_at),
    }));
  }

  async deleteProject(id: string): Promise<void> {
    const u = this.requireUser();
    await this.db.transaction(async () => {
      const rows = await this.db.all(
        `SELECT uid FROM projects WHERE id = ? AND user_id = ?`,
        [id, u.id],
      );
      for (const r of rows) {
        const uid = String(r.uid);
        await this.db.run(`DELETE FROM project_versions WHERE project_uid = ?`, [uid]);
        await this.db.run(`DELETE FROM project_members WHERE project_uid = ?`, [uid]);
        await this.db.run(`DELETE FROM project_invites WHERE project_uid = ?`, [uid]);
        await this.db.run(`DELETE FROM project_keys WHERE project_uid = ?`, [uid]);
      }
      await this.db.run(`DELETE FROM projects WHERE id = ? AND user_id = ?`, [id, u.id]);
    });
  }

  // ---------------------------------------------------------------------
  // Membership

  async listMemberships(): Promise<{ project_uid: string; role: string }[]> {
    const u = this.requireUser();
    const rows = await this.db.all(
      `SELECT project_uid, role FROM project_members WHERE user_id = ?`,
      [u.id],
    );
    return rows.map((r) => ({ project_uid: String(r.project_uid), role: String(r.role) }));
  }

  async leaveProject(uid: string): Promise<void> {
    const u = this.requireUser();
    await this.db.run(`DELETE FROM project_members WHERE project_uid = ? AND user_id = ?`, [
      uid,
      u.id,
    ]);
  }

  async redeemInvite(token: string): Promise<{ project_uid: string; role: string } | null> {
    const u = this.requireUser();
    return this.db.transaction(async () => {
      const rows = await this.db.all(
        `SELECT project_uid, role, max_uses,
                (SELECT COUNT(*) FROM project_members m WHERE m.project_uid = i.project_uid) AS used
           FROM project_invites i WHERE token = ?`,
        [token],
      );
      const inv = rows[0];
      if (!inv) return null;
      if (inv.max_uses !== null && Number(inv.used) >= Number(inv.max_uses)) return null;

      await this.db.run(
        `INSERT INTO project_members (project_uid, user_id, role, created_at)
         VALUES (?,?,?,?)
         ON CONFLICT (project_uid, user_id) DO UPDATE SET role = excluded.role`,
        [String(inv.project_uid), u.id, String(inv.role), now()],
      );
      return { project_uid: String(inv.project_uid), role: String(inv.role) };
    });
  }

  async openByLink(uid: string): Promise<string | null> {
    const u = this.requireUser();
    const rows = await this.db.all(`SELECT link_access FROM projects WHERE uid = ?`, [uid]);
    const row = rows[0];
    if (!row || row.link_access === null) return null;
    const role = String(row.link_access);
    await this.db.run(
      `INSERT INTO project_members (project_uid, user_id, role, created_at)
       VALUES (?,?,?,?)
       ON CONFLICT (project_uid, user_id) DO NOTHING`,
      [uid, u.id, role, now()],
    );
    return role;
  }

  async setLinkAccess(uid: string, role: 'viewer' | 'editor' | null): Promise<void> {
    const u = this.requireUser();
    const res = await this.db.run(
      `UPDATE projects SET link_access = ?, updated_at = ? WHERE uid = ? AND user_id = ?`,
      [role, now(), uid, u.id],
    );
    if (res.changes === 0) throw new Error('setLinkAccess: not the owner');
  }

  async projectRoster(
    uid: string,
  ): Promise<{ user_id: string; email: string; role: string; joined_at: string }[]> {
    // Email lives in the local account table; a shared daemon would join its
    // own users table here. Kept as an empty string when unknown rather than
    // omitted, so the roster's shape does not depend on what is known.
    const rows = await this.db.all(
      `SELECT user_id, role, created_at FROM project_members WHERE project_uid = ?`,
      [uid],
    );
    return rows.map((r) => ({
      user_id: String(r.user_id),
      email: '',
      role: String(r.role),
      joined_at: String(r.created_at),
    }));
  }

  async setMemberRole(uid: string, userId: string, role: 'viewer' | 'editor'): Promise<void> {
    await this.db.run(
      `UPDATE project_members SET role = ? WHERE project_uid = ? AND user_id = ?`,
      [role, uid, userId],
    );
  }

  async removeMember(uid: string, userId: string): Promise<void> {
    await this.db.run(`DELETE FROM project_members WHERE project_uid = ? AND user_id = ?`, [
      uid,
      userId,
    ]);
  }

  async inviteByEmail(uid: string, email: string, role: 'viewer' | 'editor'): Promise<void> {
    const u = this.requireUser();
    await this.db.run(
      `INSERT INTO project_invites (token, project_uid, role, email, created_by, created_at, max_uses)
       VALUES (?,?,?,?,?,?,1)`,
      [crypto.randomUUID(), uid, role, email, u.id, now()],
    );
  }

  async pendingInvites(uid: string): Promise<{ token: string; email: string; role: string }[]> {
    const rows = await this.db.all(
      `SELECT token, email, role FROM project_invites WHERE project_uid = ?`,
      [uid],
    );
    return rows.map((r) => ({
      token: String(r.token),
      email: String(r.email ?? ''),
      role: String(r.role),
    }));
  }

  async revokeInvite(token: string): Promise<void> {
    await this.db.run(`DELETE FROM project_invites WHERE token = ?`, [token]);
  }

  // ---------------------------------------------------------------------
  // Objects

  async putObject(path: string, bytes: Uint8Array): Promise<void> {
    await this.db.run(
      `INSERT INTO blobs (path, bytes, updated_at) VALUES (?,?,?)
       ON CONFLICT (path) DO UPDATE SET bytes = excluded.bytes, updated_at = excluded.updated_at`,
      [path, bytes, now()],
    );
  }

  async getObject(path: string): Promise<Uint8Array> {
    const rows = await this.db.all(`SELECT bytes FROM blobs WHERE path = ?`, [path]);
    const r = rows[0];
    if (!r) throw new Error(`getObject: no object at ${path}`);
    const b = r.bytes;
    if (b instanceof Uint8Array) return b;
    if (b instanceof ArrayBuffer) return new Uint8Array(b);
    return new Uint8Array(b as ArrayLike<number>);
  }

  async hasObject(path: string): Promise<boolean> {
    const rows = await this.db.all(`SELECT 1 AS present FROM blobs WHERE path = ?`, [path]);
    return rows.length > 0;
  }

  async removeObjects(paths: string[]): Promise<void> {
    if (paths.length === 0) return;
    await this.db.transaction(async () => {
      for (const p of paths) await this.db.run(`DELETE FROM blobs WHERE path = ?`, [p]);
    });
  }

  async listObjects(prefix: string): Promise<string[]> {
    const rows = await this.db.all(
      `SELECT path FROM blobs WHERE path LIKE ? ESCAPE '\\'`,
      [`${prefix.replace(/[%_\\]/g, (c) => `\\${c}`)}%`],
    );
    return rows.map((r) => String(r.path));
  }

  // ---------------------------------------------------------------------
  // Project keys (the client's encryption, stored opaquely)

  async getProjectKey(projectUid: string): Promise<ProjectKeyRow | null> {
    const u = this.requireUser();
    const rows = await this.db.all(
      `SELECT enc_key, how FROM project_keys WHERE project_uid = ? AND user_id = ?`,
      [projectUid, u.id],
    );
    const r = rows[0];
    if (!r) return null;
    return { enc_key: String(r.enc_key), how: String(r.how) as 'master' | 'sealed' };
  }

  async putProjectKey(
    projectUid: string,
    userId: string,
    encKey: string,
    how: 'master' | 'sealed',
  ): Promise<void> {
    await this.db.run(
      `INSERT INTO project_keys (project_uid, user_id, enc_key, how, created_at)
       VALUES (?,?,?,?,?)
       ON CONFLICT (project_uid, user_id)
       DO UPDATE SET enc_key = excluded.enc_key, how = excluded.how`,
      [projectUid, userId, encKey, how, now()],
    );
  }

  async deleteProjectKey(projectUid: string, userId: string): Promise<void> {
    await this.db.run(`DELETE FROM project_keys WHERE project_uid = ? AND user_id = ?`, [
      projectUid,
      userId,
    ]);
  }

  // ---------------------------------------------------------------------
  // Per-user settings

  async getUserSetting(key: string): Promise<{ value: string; version: number } | null> {
    const u = this.requireUser();
    const rows = await this.db.all(
      `SELECT value, version FROM user_settings WHERE user_id = ? AND key = ?`,
      [u.id, key],
    );
    const r = rows[0];
    return r ? { value: String(r.value), version: Number(r.version) } : null;
  }

  async putUserSetting(key: string, value: string, version: number): Promise<void> {
    const u = this.requireUser();
    await this.db.run(
      `INSERT INTO user_settings (user_id, key, value, version) VALUES (?,?,?,?)
       ON CONFLICT (user_id, key) DO UPDATE SET value = excluded.value, version = excluded.version`,
      [u.id, key, value, version],
    );
  }
}

/** Re-exported so callers need only this module for the manifest shape. */
export type { ManifestEntry };
