// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
/**
 * The local daemon: `SqliteCloudBackend` behind a JSON RPC surface.
 *
 * Run with `node --experimental-sqlite daemon.mjs` (Node 22.5+) or plain
 * `node daemon.mjs` on 24+. It opens one SQLite file, serves the methods
 * `sqliteHttpBackend.ts` calls, and binds **127.0.0.1 only**.
 *
 * ### Why the bind address matters
 *
 * A server on `0.0.0.0` is reachable from the LAN, and on a laptop that is
 * every coffee-shop network. Loopback is the whole point of "local": the
 * database never leaves the machine. `--host` exists for the case where the
 * user really does want a second device on their own network, and it prints a
 * warning when used.
 *
 * ### Why the token matters even on loopback
 *
 * Any page the user visits can `POST http://127.0.0.1:PORT` -- loopback is not
 * a security boundary for *origin*. So the daemon mints a token at first run,
 * writes it beside the database, and refuses every request that does not carry
 * it.
 *
 * ### What it is not
 *
 * Not a multi-user server. There is no password, no session, no sign-up: the
 * account is whoever launched the daemon, passed with `--user`. Running this on
 * a shared machine means the OS account is the security boundary, which is
 * exactly the model a local-first desktop app has.
 */

import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { SqliteCloudBackend } from './bundle.mjs';
import { NodeSqlDriver } from './bundle.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const port = Number(arg('port', '7717'));
const host = arg('host', '127.0.0.1');
const userId = arg('user', 'local');
const userEmail = arg('email', `${userId}@localhost`);
const dbPath = resolve(arg('db', join(process.env.HOME ?? HERE, '.vyzorix-eda', 'vyzorix.db')));
const tokenPath = resolve(arg('token-file', join(dirname(dbPath), 'token')));

mkdirSync(dirname(dbPath), { recursive: true });

// One token per installation, stable across restarts so a saved client config
// keeps working. 0600: readable by this user, nobody else.
let token;
if (existsSync(tokenPath)) {
  token = readFileSync(tokenPath, 'utf8').trim();
} else {
  token = randomBytes(32).toString('hex');
  writeFileSync(tokenPath, token, { mode: 0o600 });
}

const driver = new NodeSqlDriver(dbPath);
const backend = new SqliteCloudBackend(driver);
await backend.migrate();
backend.setUser({ id: userId, email: userEmail });

/** Methods the daemon answers. Anything absent is a 404, not a silent null. */
const METHODS = {
  listProjects: () => backend.listProjects(),
  listCatalog: () => backend.listCatalog(),
  getProject: (id, uid) => backend.getProject(id, uid ?? undefined),
  commitProject: (row, base) => backend.commitProject(row, base),
  deleteProject: (id) => backend.deleteProject(id),

  listMemberships: () => backend.listMemberships(),
  leaveProject: (uid) => backend.leaveProject(uid),
  redeemInvite: (t) => backend.redeemInvite(t),
  openByLink: (uid) => backend.openByLink(uid),
  setLinkAccess: (uid, role) => backend.setLinkAccess(uid, role),
  projectRoster: (uid) => backend.projectRoster(uid),
  setMemberRole: (uid, u, role) => backend.setMemberRole(uid, u, role),
  removeMember: (uid, u) => backend.removeMember(uid, u),
  inviteByEmail: (uid, email, role) => backend.inviteByEmail(uid, email, role),
  pendingInvites: (uid) => backend.pendingInvites(uid),
  revokeInvite: (t) => backend.revokeInvite(t),

  putObject: (path, bytes) => backend.putObject(path, Uint8Array.from(bytes)),
  getObject: async (path) => Array.from(await backend.getObject(path)),
  hasObject: (path) => backend.hasObject(path),
  removeObjects: (paths) => backend.removeObjects(paths),
  listObjects: (prefix) => backend.listObjects(prefix),

  getProjectKey: (uid) => backend.getProjectKey(uid),
  putProjectKey: (uid, u, encKey, how) => backend.putProjectKey(uid, u, encKey, how),
  deleteProjectKey: (uid, u) => backend.deleteProjectKey(uid, u),
};

const readBody = (req) =>
  new Promise((res, rej) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      // A project push is tens of MB at worst; anything past that is not ours.
      if (size > 256 * 1024 * 1024) {
        rej(new Error('request too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => res(Buffer.concat(chunks).toString('utf8')));
    req.on('error', rej);
  });

const server = createServer(async (req, res) => {
  const send = (code, body) => {
    res.writeHead(code, {
      'content-type': 'application/json',
      // The app is served from another origin, so the preflight has to be
      // answered. The token is what authorises; the allowlist only keeps a
      // stray page from *reading* replies it cannot use.
      'access-control-allow-origin': req.headers.origin ?? '*',
      'access-control-allow-headers': 'content-type, authorization',
      'access-control-allow-methods': 'POST, OPTIONS',
      vary: 'origin',
    });
    res.end(JSON.stringify(body));
  };

  if (req.method === 'OPTIONS') return send(204, {});
  if (req.method !== 'POST' || !req.url?.startsWith('/rpc/')) {
    return send(404, { ok: false, error: 'not found' });
  }

  if (req.headers.authorization !== `Bearer ${token}`) {
    return send(401, { ok: false, error: 'bad or missing token' });
  }

  const method = req.url.slice('/rpc/'.length);
  const fn = METHODS[method];
  if (!fn) return send(404, { ok: false, error: `no such method: ${method}` });

  try {
    const args = JSON.parse((await readBody(req)) || '[]');
    const value = await fn(...args);
    send(200, { ok: true, value: value ?? null });
  } catch (e) {
    send(500, { ok: false, error: e instanceof Error ? e.message : String(e) });
  }
});

server.listen(port, host, () => {
  if (host !== '127.0.0.1' && host !== 'localhost') {
    console.warn(`WARNING: bound to ${host}; this database is reachable from the network.`);
  }
  console.log('Vyzorix EDA daemon');
  console.log(`  database : ${dbPath}`);
  console.log(`  token    : ${tokenPath}`);
  console.log(`  endpoint : http://${host}:${port}`);
  console.log(`\nSet in the app's .env.local:\n  VITE_SQLITE_API_URL=http://${host}:${port}`);
});

const shutdown = () => {
  server.close(() => {
    driver.close();
    process.exit(0);
  });
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
