// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
/**
 * `CloudBackend` over HTTP to the local daemon.
 *
 * The daemon runs `SqliteCloudBackend` against a file; this is the browser's
 * half of that conversation. One POST per method, JSON in and out, and the
 * method name in the path -- the surface is small enough that a hand-written
 * client beats a generated one, and a hand-written client is one file to read
 * when a call misbehaves.
 *
 * ### Why not call the database from the browser
 *
 * Because the browser cannot. SQLite is a file, and a page has no file. The
 * alternatives are sql.js over IndexedDB (a second copy of every project, and
 * two places that can disagree) or this. A localhost daemon keeps one database,
 * one writer, and the compare-and-swap in `commitProject` meaningful.
 *
 * ### The contract it keeps
 *
 * Same as `supabaseBackend.ts`: **a method either fulfils its contract or
 * rejects.** A non-2xx response rejects with the daemon's message; a `null`
 * result is only ever the documented "stale base" or "no such row", never an
 * error wearing a null's clothes.
 */

import type {
  CatalogRow,
  CloudBackend,
  ProjectKeyRow,
  ProjectRow,
  RowFile,
} from './backend.js';

interface RpcOk<T> {
  ok: true;
  value: T;
}
interface RpcErr {
  ok: false;
  error: string;
}

type RpcReply<T> = RpcOk<T> | RpcErr;

/**
 * Build a backend that speaks to `baseUrl`.
 *
 * `token`, when given, is sent as a bearer and is what the daemon checks
 * before it answers anything: a page on any origin can reach a localhost port,
 * so the token -- not the address -- is what says the caller may write.
 */
export function sqliteHttpBackend(baseUrl: string, token?: string): CloudBackend {
  const base = baseUrl.replace(/\/+$/, '');

  async function call<T>(method: string, args: unknown[]): Promise<T> {
    const res = await fetch(`${base}/rpc/${method}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(args),
    });

    if (!res.ok) {
      // A 404 from the daemon means the method is not implemented there, which
      // is a deployment mistake, not a data one; say so rather than "not found".
      const detail = await res.text().catch(() => '');
      throw new Error(`${method}: HTTP ${res.status}${detail ? ` - ${detail}` : ''}`);
    }

    const reply = (await res.json()) as RpcReply<T>;
    if (!reply.ok) throw new Error(`${method}: ${reply.error}`);
    return reply.value;
  }

  return {
    listProjects: () =>
      call('listProjects', []) as ReturnType<CloudBackend['listProjects']>,

    listCatalog: () => call('listCatalog', []) as Promise<CatalogRow[]>,

    getProject: (id: string, uid?: string) =>
      call('getProject', [id, uid ?? null]) as Promise<ProjectRow | null>,

    commitProject: (row: ProjectRow & { user_id: string }, base: number) =>
      call('commitProject', [row, base]) as Promise<number | null>,

    deleteProject: (id: string) => call('deleteProject', [id]) as Promise<void>,

    putObject: (path: string, bytes: Uint8Array) =>
      // Bytes travel as a plain number array: JSON has no binary type, and a
      // base64 step would be one more place to get the encoding wrong. Blobs
      // here are already-gzipped project files, not multi-megabyte streams.
      call('putObject', [path, Array.from(bytes)]) as Promise<void>,

    getObject: async (path: string) => {
      const arr = await call<number[]>('getObject', [path]);
      return new Uint8Array(arr);
    },

    hasObject: (path: string) => call('hasObject', [path]) as Promise<boolean>,

    removeObjects: (paths: string[]) => call('removeObjects', [paths]) as Promise<void>,

    listObjects: (prefix: string) => call('listObjects', [prefix]) as Promise<string[]>,

    // Membership and keys are optional on the interface; the daemon implements
    // all of them, so they are present here rather than omitted.
    listMemberships: () => call('listMemberships', []) as never,
    leaveProject: (uid: string) => call('leaveProject', [uid]) as Promise<void>,
    redeemInvite: (t: string) => call('redeemInvite', [t]) as never,
    openByLink: (uid: string) => call('openByLink', [uid]) as Promise<string | null>,
    setLinkAccess: (uid: string, role: 'viewer' | 'editor' | null) =>
      call('setLinkAccess', [uid, role]) as Promise<void>,
    projectRoster: (uid: string) => call('projectRoster', [uid]) as never,
    setMemberRole: (uid: string, userId: string, role: 'viewer' | 'editor') =>
      call('setMemberRole', [uid, userId, role]) as Promise<void>,
    removeMember: (uid: string, userId: string) =>
      call('removeMember', [uid, userId]) as Promise<void>,
    inviteByEmail: (uid: string, email: string, role: 'viewer' | 'editor') =>
      call('inviteByEmail', [uid, email, role]) as Promise<void>,
    pendingInvites: (uid: string) => call('pendingInvites', [uid]) as never,
    revokeInvite: (token: string) => call('revokeInvite', [token]) as Promise<void>,

    getProjectKey: (uid: string) => call('getProjectKey', [uid]) as Promise<ProjectKeyRow | null>,
    putProjectKey: (uid: string, userId: string, encKey: string, how: 'master' | 'sealed') =>
      call('putProjectKey', [uid, userId, encKey, how]) as Promise<void>,
    deleteProjectKey: (uid: string, userId: string) =>
      call('deleteProjectKey', [uid, userId]) as Promise<void>,
  };
}

/** The manifest entry shape, re-exported for callers that only import here. */
export type { RowFile };
