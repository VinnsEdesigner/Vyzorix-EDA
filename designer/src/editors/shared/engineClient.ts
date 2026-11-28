// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
/**
 * The browser's client for the engine server.
 *
 * ### What it does and does not do
 *
 * It calls the RPC surface in `proto/vyzorix/engine/v1/engine.proto`. It does
 * **not** replace the local engine: with no `VITE_ENGINE_URL` the app uses the
 * in-browser engine exactly as before, and nothing here is constructed. The two
 * are alternatives chosen at startup, not a migration in progress, so a build
 * with no server behaves identically to the build before this file existed.
 *
 * ### Why Connect's JSON protocol here
 *
 * `createConnectTransport` with `useBinaryFormat: false` speaks Connect's
 * JSON over plain HTTP/1.1, which means no `Content-Type` negotiation, no
 * proxy, and a request you can reproduce with `curl`. Binary protobuf is a
 * one-line change (`useBinaryFormat: true`) when payload size starts to
 * matter -- `GetRegion` on a large board is the case that will.
 *
 * ### What the client is for
 *
 * The expensive, infrequent work: DRC, ERC, export, and opening a document
 * large enough that parsing it in the browser is the thing that hurts. The
 * interactive edit loop stays local, because a drag that waits for a round trip
 * is worse than a drag that does not.
 */

import { createClient, type Client } from '@connectrpc/connect';
import { createConnectTransport } from '@connectrpc/connect-web';
import {
  type DocumentKind,
  EngineService,
  type DocumentSummary,
  type DrcResult,
  type EditOperation,
  type JobStatus,
  type OpenDocumentResponse,
} from '../../gen/vyzorix/engine/v1/engine_pb.js';

/**
 * Where the engine is, or undefined when this build has no server.
 *
 * When the supervisor serves the app, the engine is mounted on the *same*
 * origin under `/engine` (see `server/supervisor/proxy.mjs`), so the default is
 * that path rather than an absolute URL: same-origin means no CORS preflight
 * and no second address to configure. `VITE_ENGINE_URL` overrides it for a
 * deployment that puts the engine somewhere else.
 */
export const engineUrl: string | undefined =
  (import.meta.env.VITE_ENGINE_URL as string | undefined) ??
  (import.meta.env.VITE_ENGINE_SAME_ORIGIN === '1' ? '/engine' : undefined);

/** True when a server is configured. */
export const engineRemote = Boolean(engineUrl);

let client: Client<typeof EngineService> | null = null;

/**
 * SHA-256 of the board text, hex.
 *
 * The session cache key. Same bytes, same session -- which is what lets a
 * re-open skip the upload entirely. Not a security boundary: it says which
 * document is wanted, and a server that could be lied to about that already has
 * the bytes.
 */
async function contentHash(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-256', bytes as unknown as ArrayBuffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/** The RPC client, or null when no server is configured. */
export function engineClient(): Client<typeof EngineService> | null {
  if (!engineUrl) return null;
  client ??= createClient(
    EngineService,
    createConnectTransport({ baseUrl: engineUrl, useBinaryFormat: false }),
  );
  return client;
}

/** An open document on the server, with the calls that act on it. */
export interface RemoteDocument {
  session: string;
  summary: DocumentSummary;
  /** Apply a batch of edits as one undo step. */
  applyEdits(
    operations: EditOperation[],
    label: string,
    baseVersion: bigint,
  ): Promise<{
    version: bigint;
    upserted: { id?: { value: string }; text: string; type: string }[];
    removed: { value: string }[];
  }>;
  undo(): Promise<boolean>;
  redo(): Promise<boolean>;
  /** The document as text, as File > Save writes it. */
  save(): Promise<string>;
  /**
   * Run DRC to completion and return the diagnostics.
   *
   * Polls with `onProgress` so a caller can show the phase the engine is in --
   * on a 3 MB board this took 44 seconds in a browser worker, and a caller that
   * cannot say what is happening for that long has a frozen-looking app.
   */
  runDrc(onProgress?: (s: JobStatus) => void): Promise<DrcResult>;
  /** The board's preamble with no items: layers, stackup, settings, nets. */
  skeleton(): Promise<string>;
  /**
   * The items in a region, as s-expression text.
   *
   * `types` restricts the classes (`FOOTPRINT`, `PCB_TRACK`, ...); empty means
   * all. `omitZoneFill` drops the filled polygons, which are most of a board's
   * bytes and can be regenerated.
   */
  region(
    origin: { x: bigint; y: bigint },
    size: { x: bigint; y: bigint },
    opts?: { types?: string[]; omitZoneFill?: boolean; intersecting?: boolean },
  ): Promise<{ id: string; text: string; type: string }[]>;
  /**
   * The ratsnest lines on screen.
   *
   * Computed by the server because a ratsnest is whole-board information: which
   * pads share a net and which are still unconnected. A client holding one
   * viewport could not derive it.
   */
  ratsnest(
    origin: { x: bigint; y: bigint },
    size: { x: bigint; y: bigint },
  ): Promise<{
    lines: { start: { x: bigint; y: bigint }; end: { x: bigint; y: bigint }; netCode: number }[];
    rebuilt: boolean;
  }>;
  close(): Promise<void>;
}

/** Open a board on the server. Throws when no server is configured. */
export async function openRemote(
  kind: DocumentKind,
  fileName: string,
  text: string,
  projectText?: string,
  rulesText?: string,
): Promise<RemoteDocument> {
  const c = engineClient();
  if (!c) throw new Error('openRemote: no engine server configured (VITE_ENGINE_URL)');

  const hash = await contentHash(text);

  // Ask first with the digest alone. The server either still holds the board --
  // in which case this open costs a few hundred bytes and no parse -- or it
  // does not, and the text goes on the second call.
  //
  // Two round trips on a cold open is the price of never sending 3.2 MB that
  // the server already has. On the same machine that is microseconds; across a
  // network it is one RTT, against seconds of upload.
  let opened = await c
    .openDocument({
      kind,
      fileName,
      text: '',
      projectText: projectText ?? '',
      rulesText: rulesText ?? '',
      contentHash: hash,
    })
    .catch(() => null); // a miss is `not_found`: send the bytes instead

  if (!opened?.reused) {
    opened = await c.openDocument({
      kind,
      fileName,
      text,
      projectText: projectText ?? '',
      rulesText: rulesText ?? '',
      contentHash: hash,
    });
  }

  const session = opened.session;

  return {
    session,
    summary: opened.summary!,

    async applyEdits(operations, label, baseVersion) {
      const r = await c.applyEdits({ session, operations, label, baseVersion });
      return { version: r.version, upserted: r.upserted, removed: r.removed };
    },

    async undo() {
      return (await c.undo({ session })).applied;
    },

    async redo() {
      return (await c.redo({ session })).applied;
    },

    async save() {
      return (await c.saveDocument({ session })).text;
    },

    async runDrc(onProgress) {
      const started = await c.startDrc({ session });
      for (;;) {
        const status = await c.getDrcStatus({ job: started.job });
        onProgress?.(status);
        if (status.state !== 1 /* JOB_STATE_RUNNING */) {
          if (status.state !== 2 /* JOB_STATE_DONE */) {
            throw new Error(status.error || 'DRC failed');
          }
          break;
        }
        await new Promise((r) => setTimeout(r, 500));
      }
      return c.getDrcResult({ job: started.job });
    },

    async skeleton() {
      return (await c.getSkeleton({ session })).text;
    },

    async region(origin, size, opts) {
      const r = await c.getRegion({
        session,
        region: { origin, size },
        intersecting: opts?.intersecting ?? true,
        omitZoneFill: opts?.omitZoneFill ?? true,
        types: opts?.types ?? [],
      });
      return r.items.map((i) => ({
        id: i.id?.value ?? '',
        text: i.text,
        type: i.type,
      }));
    },

    async ratsnest(origin, size) {
      const r = await c.getRatsnest({ session, region: { origin, size } });
      // The generated type marks the points optional (proto3 messages are), so
      // they are filled here rather than leaked to every caller.
      return {
        lines: r.lines.map((l) => ({
          start: { x: l.start?.x ?? 0n, y: l.start?.y ?? 0n },
          end: { x: l.end?.x ?? 0n, y: l.end?.y ?? 0n },
          netCode: l.netCode,
        })),
        // proto3 JSON omits default values, so a false `rebuilt` arrives as
        // undefined. Callers ask a yes/no question, so answer one.
        rebuilt: r.rebuilt ?? false,
      };
    },

    async close() {
      await c.closeDocument({ session });
    },
  };
}
