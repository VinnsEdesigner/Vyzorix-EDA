// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
/**
 * `SqlDriver` over `node:sqlite`, for the local daemon.
 *
 * Node 22.5+ ships SQLite in the standard library, so the daemon needs no
 * native module and no build step: `node --experimental-sqlite` (or 24+, where
 * it is stable) opens a file and this class is the whole adapter.
 *
 * Kept out of `sqliteBackend.ts` on purpose. That module is imported by tests
 * and by the browser build, and `node:sqlite` is neither. This file is the only
 * place that knows a database is a file.
 */

import { DatabaseSync } from 'node:sqlite';
import type { SqlDriver } from './sqliteBackend.js';

export class NodeSqlDriver implements SqlDriver {
  private readonly db: DatabaseSync;
  private depth = 0;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    // WAL keeps a read from blocking the write that follows it, which is the
    // normal shape here: list the projects, then commit one.
    this.db.exec('PRAGMA journal_mode = WAL');
    this.db.exec('PRAGMA foreign_keys = ON');
    this.db.exec('PRAGMA busy_timeout = 5000');
  }

  async all(sql: string, params: readonly unknown[] = []): Promise<Record<string, unknown>[]> {
    return this.db.prepare(sql).all(...(params as never[])) as Record<string, unknown>[];
  }

  async run(sql: string, params: readonly unknown[] = []): Promise<{ changes: number }> {
    const r = this.db.prepare(sql).run(...(params as never[]));
    return { changes: Number(r.changes) };
  }

  /**
   * Nested calls join the outer transaction rather than opening a second one,
   * which SQLite would reject. `commitProject` calls `recordVersion` inside its
   * own transaction; a driver that started a second one there would fail at
   * the second write.
   */
  async transaction<T>(fn: () => Promise<T>): Promise<T> {
    if (this.depth > 0) {
      this.depth++;
      try {
        return await fn();
      } finally {
        this.depth--;
      }
    }

    this.db.exec('BEGIN IMMEDIATE');
    this.depth = 1;
    try {
      const out = await fn();
      this.db.exec('COMMIT');
      return out;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    } finally {
      this.depth = 0;
    }
  }

  close(): void {
    this.db.close();
  }
}
