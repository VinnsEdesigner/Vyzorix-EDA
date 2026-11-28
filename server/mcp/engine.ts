// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
/**
 * The engine, as a client an MCP host can call.
 *
 * ### Why this is thin
 *
 * The engine server already answers every question a design tool has: open a
 * document, read it, edit it, check it, export it. This file adds no EDA logic
 * of its own -- it maps tool names onto RPCs and keeps the session handles.
 * Anything cleverer would be a second implementation of the editor, and the two
 * would disagree.
 *
 * ### Why not the browser
 *
 * The editor has its own AI bridge, but it lives inside the app bundle and needs
 * a tab, a window and a user watching. An MCP host is a program: it wants a
 * document, not somebody's session. The engine server is exactly that program,
 * and it already runs headless -- which is why nothing here touches a browser,
 * a DOM, or `window`.
 *
 * ### Sessions
 *
 * One open document is one session id, held here so a client can say "read the
 * board" without repeating the board. The engine caches sessions against content
 * too, so reopening the same bytes is free. `close_document` is the only thing
 * that must be remembered to do.
 */

import type { Client } from '@connectrpc/connect';
import { createConnectTransport } from '@connectrpc/connect-web';
import { createClient } from '@connectrpc/connect';
import {
  DocumentKind,
  EngineService,
} from '@vyzorix/designer/src/gen/vyzorix/engine/v1/engine_pb.js';

/** Where the engine is. `--engine` on the command line overrides. */
export const DEFAULT_ENGINE_URL = 'http://127.0.0.1:7718';

/** One document this server has open. */
interface OpenDocument {
  session: string;
  fileName: string;
  /** The summary the engine returned, so a tool can answer without a round trip. */
  summary: Record<string, unknown>;
}

/**
 * The engine client, plus the documents it currently has open.
 *
 * A class rather than free functions so a test can hold two independent
 * instances, and so "which document is this tool talking about" is answered by
 * one field rather than by a module-level global.
 */
export class Engine {
  private readonly rpc: Client<typeof EngineService>;
  private readonly documents = new Map<string, OpenDocument>();
  /** The document a bare `read` means: the most recently opened one. */
  private current: string | null = null;

  constructor(private readonly baseUrl: string = DEFAULT_ENGINE_URL) {
    this.rpc = createClient(
      EngineService,
      createConnectTransport({ baseUrl, useBinaryFormat: false }),
    );
  }

  /**
   * Open a document from text, or reuse the session the engine already holds
   * for those exact bytes.
   *
   * The probe-then-send shape is the engine's own contract: a hash names a
   * session, and only a miss needs the bytes. It matters here more than in the
   * browser -- an MCP host may be across a network.
   */
  async open(
    fileName: string,
    text: string,
    kind: DocumentKind = DocumentKind.PCB,
    sheets: Record<string, string> = {},
  ): Promise<OpenDocument> {
    // The hash covers the root and every child sheet: a change to a child is a
    // different hierarchy, and reusing a session for it would be wrong.
    const hash = await sha256Hex(
      `${text}\n${Object.entries(sheets)
        .map(([n, t]) => `${n}:${t}`)
        .join('\n')}`,
    );

    let res = await this.rpc
      .openDocument({ kind, fileName, text: '', contentHash: hash })
      .catch(() => null);

    if (!res?.reused) {
      res = await this.rpc.openDocument({
        kind,
        fileName,
        text,
        contentHash: hash,
        sheetFiles: sheets,
      });
    }

    const doc: OpenDocument = {
      session: res.session,
      fileName,
      summary: (res.summary ?? {}) as unknown as Record<string, unknown>,
    };

    this.documents.set(res.session, doc);
    this.current = res.session;
    return doc;
  }

  /** The document a tool means, by session id or by "whatever is current". */
  resolve(session?: string): OpenDocument {
    const id = session ?? this.current;
    if (!id) throw new Error('no document is open: call open_document first');

    const doc = this.documents.get(id);
    if (!doc) throw new Error(`no such open document: ${id}`);
    return doc;
  }

  list(): { session: string; fileName: string; current: boolean }[] {
    return [...this.documents.values()].map((d) => ({
      session: d.session,
      fileName: d.fileName,
      current: d.session === this.current,
    }));
  }

  async close(session?: string): Promise<string> {
    const doc = this.resolve(session);
    await this.rpc.closeDocument({ session: doc.session });
    this.documents.delete(doc.session);
    if (this.current === doc.session) {
      this.current = [...this.documents.keys()][0] ?? null;
    }
    return doc.session;
  }

  /** The client, for the tool layer. Not for callers outside this module. */
  get client(): Client<typeof EngineService> {
    return this.rpc;
  }

  /** The engine's address, for an error message that names what did not answer. */
  get url(): string {
    return this.baseUrl;
  }
}

/** SHA-256 of a string, hex. The engine's session cache key. */
export async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-256', bytes as unknown as ArrayBuffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}
