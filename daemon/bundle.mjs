// designer/src/cloud/sqliteBackend.ts
var SCHEMA = [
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
   )`
];
var now = () => (/* @__PURE__ */ new Date()).toISOString();
var parseFiles = (raw) => {
  if (typeof raw !== "string" || raw === "") return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
};
var SqliteCloudBackend = class {
  constructor(db) {
    this.db = db;
    this.user = null;
  }
  /** Create the tables. Safe to call on every start. */
  async migrate() {
    for (const stmt of SCHEMA) await this.db.run(stmt);
  }
  setUser(user) {
    this.user = user;
  }
  requireUser() {
    if (!this.user) throw new Error("SqliteCloudBackend: no signed-in user");
    return this.user;
  }
  // ---------------------------------------------------------------------
  // Reads
  async listProjects() {
    const u = this.requireUser();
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
      [u.id, u.id]
    );
    return rows.map((r) => ({
      id: String(r.id),
      version: Number(r.version),
      uid: r.uid === null ? void 0 : String(r.uid),
      user_id: r.user_id === null ? void 0 : String(r.user_id),
      encrypted: Number(r.encrypted) === 1
    }));
  }
  async listCatalog() {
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
      [u.id, u.id]
    );
    return rows.map((r) => ({
      id: String(r.id),
      version: Number(r.version),
      uid: r.uid === null ? void 0 : String(r.uid),
      user_id: r.user_id === null ? void 0 : String(r.user_id),
      name: r.name === null ? null : String(r.name),
      enc_meta: r.enc_meta === null ? null : String(r.enc_meta),
      updated_at: r.updated_at === null ? null : String(r.updated_at)
    }));
  }
  async getProject(id, uid) {
    const u = this.requireUser();
    const rows = await this.db.all(
      `SELECT p.* FROM projects p
         LEFT JOIN project_members m ON m.project_uid = p.uid AND m.user_id = ?
        WHERE p.id = ? AND (? IS NOT NULL AND p.uid = ? OR p.user_id = ? OR m.user_id IS NOT NULL)`,
      [u.id, id, uid ?? null, uid ?? "", u.id]
    );
    const r = rows[0];
    if (!r) return null;
    return {
      id: String(r.id),
      uid: String(r.uid),
      user_id: String(r.user_id),
      name: String(r.name ?? ""),
      created_at: String(r.created_at),
      updated_at: String(r.updated_at),
      version: Number(r.version),
      files: parseFiles(r.files),
      enc_meta: r.enc_meta === null ? null : String(r.enc_meta),
      link_access: r.link_access ?? null
    };
  }
  // ---------------------------------------------------------------------
  // Writes
  async commitProject(row, base) {
    const u = this.requireUser();
    const uid = row.uid ?? row.id;
    const stamp = now();
    return this.db.transaction(async () => {
      const existing = await this.db.all(
        `SELECT version, user_id FROM projects WHERE uid = ?`,
        [uid]
      );
      if (base === 0) {
        if (existing.length > 0) return null;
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
            stamp
          ]
        );
        await this.appendVersion(uid, row.id, u.id, row.name, row.files, stamp);
        return 1;
      }
      const cur = existing[0];
      if (!cur) return null;
      if (Number(cur.version) !== base) return null;
      const next = base + 1;
      const res = await this.db.run(
        `UPDATE projects
            SET name = ?, files = ?, enc_meta = ?, version = ?, updated_at = ?
          WHERE uid = ? AND version = ?`,
        [row.name, JSON.stringify(row.files), row.enc_meta ?? null, next, stamp, uid, base]
      );
      if (res.changes === 0) return null;
      await this.appendVersion(uid, row.id, u.id, row.name, row.files, stamp);
      return next;
    });
  }
  async appendVersion(uid, id, userId, name, files, stamp) {
    await this.db.run(
      `INSERT INTO project_versions
         (project_id, project_uid, user_id, name, files, committed_at)
       VALUES (?,?,?,?,?,?)`,
      [id, uid, userId, name, JSON.stringify(files), stamp]
    );
  }
  /**
   * The interface's own `recordVersion`, which callers use to snapshot a row
   * outside a commit. `commitProject` records its version inline, so this is
   * only for an explicit "keep this manifest" call.
   */
  async recordVersion(userId, row) {
    const uid = row.uid ?? row.id;
    await this.appendVersion(uid, row.id, userId, row.name, row.files, now());
  }
  /** The committed manifests for a project, newest first. */
  async listVersions(userId, projectId, uid) {
    const rows = await this.db.all(
      `SELECT name, files, committed_at FROM project_versions
        WHERE project_uid = ? AND project_id = ? AND user_id = ?
        ORDER BY committed_at DESC, version_id DESC`,
      [uid ?? projectId, projectId, userId]
    );
    return rows.map((r) => ({
      name: String(r.name),
      files: parseFiles(r.files),
      committed_at: String(r.committed_at)
    }));
  }
  async deleteProject(id) {
    const u = this.requireUser();
    await this.db.transaction(async () => {
      const rows = await this.db.all(
        `SELECT uid FROM projects WHERE id = ? AND user_id = ?`,
        [id, u.id]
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
  async listMemberships() {
    const u = this.requireUser();
    const rows = await this.db.all(
      `SELECT project_uid, role FROM project_members WHERE user_id = ?`,
      [u.id]
    );
    return rows.map((r) => ({ project_uid: String(r.project_uid), role: String(r.role) }));
  }
  async leaveProject(uid) {
    const u = this.requireUser();
    await this.db.run(`DELETE FROM project_members WHERE project_uid = ? AND user_id = ?`, [
      uid,
      u.id
    ]);
  }
  async redeemInvite(token) {
    const u = this.requireUser();
    return this.db.transaction(async () => {
      const rows = await this.db.all(
        `SELECT project_uid, role, max_uses,
                (SELECT COUNT(*) FROM project_members m WHERE m.project_uid = i.project_uid) AS used
           FROM project_invites i WHERE token = ?`,
        [token]
      );
      const inv = rows[0];
      if (!inv) return null;
      if (inv.max_uses !== null && Number(inv.used) >= Number(inv.max_uses)) return null;
      await this.db.run(
        `INSERT INTO project_members (project_uid, user_id, role, created_at)
         VALUES (?,?,?,?)
         ON CONFLICT (project_uid, user_id) DO UPDATE SET role = excluded.role`,
        [String(inv.project_uid), u.id, String(inv.role), now()]
      );
      return { project_uid: String(inv.project_uid), role: String(inv.role) };
    });
  }
  async openByLink(uid) {
    const u = this.requireUser();
    const rows = await this.db.all(`SELECT link_access FROM projects WHERE uid = ?`, [uid]);
    const row = rows[0];
    if (!row || row.link_access === null) return null;
    const role = String(row.link_access);
    await this.db.run(
      `INSERT INTO project_members (project_uid, user_id, role, created_at)
       VALUES (?,?,?,?)
       ON CONFLICT (project_uid, user_id) DO NOTHING`,
      [uid, u.id, role, now()]
    );
    return role;
  }
  async setLinkAccess(uid, role) {
    const u = this.requireUser();
    const res = await this.db.run(
      `UPDATE projects SET link_access = ?, updated_at = ? WHERE uid = ? AND user_id = ?`,
      [role, now(), uid, u.id]
    );
    if (res.changes === 0) throw new Error("setLinkAccess: not the owner");
  }
  async projectRoster(uid) {
    const rows = await this.db.all(
      `SELECT user_id, role, created_at FROM project_members WHERE project_uid = ?`,
      [uid]
    );
    return rows.map((r) => ({
      user_id: String(r.user_id),
      email: "",
      role: String(r.role),
      joined_at: String(r.created_at)
    }));
  }
  async setMemberRole(uid, userId, role) {
    await this.db.run(
      `UPDATE project_members SET role = ? WHERE project_uid = ? AND user_id = ?`,
      [role, uid, userId]
    );
  }
  async removeMember(uid, userId) {
    await this.db.run(`DELETE FROM project_members WHERE project_uid = ? AND user_id = ?`, [
      uid,
      userId
    ]);
  }
  async inviteByEmail(uid, email, role) {
    const u = this.requireUser();
    await this.db.run(
      `INSERT INTO project_invites (token, project_uid, role, email, created_by, created_at, max_uses)
       VALUES (?,?,?,?,?,?,1)`,
      [crypto.randomUUID(), uid, role, email, u.id, now()]
    );
  }
  async pendingInvites(uid) {
    const rows = await this.db.all(
      `SELECT token, email, role FROM project_invites WHERE project_uid = ?`,
      [uid]
    );
    return rows.map((r) => ({
      token: String(r.token),
      email: String(r.email ?? ""),
      role: String(r.role)
    }));
  }
  async revokeInvite(token) {
    await this.db.run(`DELETE FROM project_invites WHERE token = ?`, [token]);
  }
  // ---------------------------------------------------------------------
  // Objects
  async putObject(path, bytes) {
    await this.db.run(
      `INSERT INTO blobs (path, bytes, updated_at) VALUES (?,?,?)
       ON CONFLICT (path) DO UPDATE SET bytes = excluded.bytes, updated_at = excluded.updated_at`,
      [path, bytes, now()]
    );
  }
  async getObject(path) {
    const rows = await this.db.all(`SELECT bytes FROM blobs WHERE path = ?`, [path]);
    const r = rows[0];
    if (!r) throw new Error(`getObject: no object at ${path}`);
    const b = r.bytes;
    if (b instanceof Uint8Array) return b;
    if (b instanceof ArrayBuffer) return new Uint8Array(b);
    return new Uint8Array(b);
  }
  async hasObject(path) {
    const rows = await this.db.all(`SELECT 1 AS present FROM blobs WHERE path = ?`, [path]);
    return rows.length > 0;
  }
  async removeObjects(paths) {
    if (paths.length === 0) return;
    await this.db.transaction(async () => {
      for (const p of paths) await this.db.run(`DELETE FROM blobs WHERE path = ?`, [p]);
    });
  }
  async listObjects(prefix) {
    const rows = await this.db.all(
      `SELECT path FROM blobs WHERE path LIKE ? ESCAPE '\\'`,
      [`${prefix.replace(/[%_\\]/g, (c) => `\\${c}`)}%`]
    );
    return rows.map((r) => String(r.path));
  }
  // ---------------------------------------------------------------------
  // Project keys (the client's encryption, stored opaquely)
  async getProjectKey(projectUid) {
    const u = this.requireUser();
    const rows = await this.db.all(
      `SELECT enc_key, how FROM project_keys WHERE project_uid = ? AND user_id = ?`,
      [projectUid, u.id]
    );
    const r = rows[0];
    if (!r) return null;
    return { enc_key: String(r.enc_key), how: String(r.how) };
  }
  async putProjectKey(projectUid, userId, encKey, how) {
    await this.db.run(
      `INSERT INTO project_keys (project_uid, user_id, enc_key, how, created_at)
       VALUES (?,?,?,?,?)
       ON CONFLICT (project_uid, user_id)
       DO UPDATE SET enc_key = excluded.enc_key, how = excluded.how`,
      [projectUid, userId, encKey, how, now()]
    );
  }
  async deleteProjectKey(projectUid, userId) {
    await this.db.run(`DELETE FROM project_keys WHERE project_uid = ? AND user_id = ?`, [
      projectUid,
      userId
    ]);
  }
  // ---------------------------------------------------------------------
  // Per-user settings
  async getUserSetting(key) {
    const u = this.requireUser();
    const rows = await this.db.all(
      `SELECT value, version FROM user_settings WHERE user_id = ? AND key = ?`,
      [u.id, key]
    );
    const r = rows[0];
    return r ? { value: String(r.value), version: Number(r.version) } : null;
  }
  async putUserSetting(key, value, version) {
    const u = this.requireUser();
    await this.db.run(
      `INSERT INTO user_settings (user_id, key, value, version) VALUES (?,?,?,?)
       ON CONFLICT (user_id, key) DO UPDATE SET value = excluded.value, version = excluded.version`,
      [u.id, key, value, version]
    );
  }
};

// designer/src/cloud/nodeSqlDriver.ts
import { DatabaseSync } from "node:sqlite";
var NodeSqlDriver = class {
  constructor(path) {
    this.depth = 0;
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode = WAL");
    this.db.exec("PRAGMA foreign_keys = ON");
    this.db.exec("PRAGMA busy_timeout = 5000");
  }
  async all(sql, params = []) {
    return this.db.prepare(sql).all(...params);
  }
  async run(sql, params = []) {
    const r = this.db.prepare(sql).run(...params);
    return { changes: Number(r.changes) };
  }
  /**
   * Nested calls join the outer transaction rather than opening a second one,
   * which SQLite would reject. `commitProject` calls `recordVersion` inside its
   * own transaction; a driver that started a second one there would fail at
   * the second write.
   */
  async transaction(fn) {
    if (this.depth > 0) {
      this.depth++;
      try {
        return await fn();
      } finally {
        this.depth--;
      }
    }
    this.db.exec("BEGIN IMMEDIATE");
    this.depth = 1;
    try {
      const out = await fn();
      this.db.exec("COMMIT");
      return out;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    } finally {
      this.depth = 0;
    }
  }
  close() {
    this.db.close();
  }
};
export {
  NodeSqlDriver,
  SqliteCloudBackend
};
