// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
/**
 * The proxy: one port in front of the client and the engine.
 *
 * ### What it fixes
 *
 * The app is served from one origin and the engine listens on another. That
 * makes every engine call a cross-origin request, which means CORS preflights,
 * an `Origin` allowlist on the engine, and two addresses to configure. Serving
 * both from one port removes all three: the browser talks to `/` for the app
 * and `/engine/...` for the RPC surface, same origin, no preflight.
 *
 * ### How routing works
 *
 * Anything whose path starts with the engine prefix is forwarded to the engine
 * child, byte for byte, including its response. Everything else is a static
 * file from the client's `dist`, falling back to `index.html` for a path with no
 * extension (the app's client-side routes).
 *
 * ### What it does not do
 *
 * It does not rewrite the engine's paths. The Connect client is configured with
 * `baseUrl: '/engine'` and Connect appends `/vyzorix.engine.v1.EngineService/...`,
 * so the engine sees its own path unchanged once the prefix is stripped. A
 * rewriting proxy would be a place for two path conventions to disagree.
 */

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { request as httpRequest } from 'node:http';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';

/** Where the engine's HTTP surface is mounted on the proxy's origin. */
export const ENGINE_PREFIX = '/engine';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.wasm': 'application/wasm',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};


/** Forward a request to the engine, preserving method, headers and body. */
function forward(
  req,
  res,
  opts,
  onError: (m) => void,
): void {
  const url = req.url ?? '/';
  const target = url.slice(ENGINE_PREFIX.length) || '/';

  const upstream = httpRequest(
    {
      host: opts.engineHost,
      port: opts.enginePort,
      method: req.method,
      path: target,
      headers: { ...req.headers, host: `${opts.engineHost}:${opts.enginePort}` },
    },
    (up) => {
      res.writeHead(up.statusCode ?? 502, up.headers);
      up.pipe(res);
    },
  );

  upstream.on('error', (err) => {
    // The engine being down is a state the supervisor is already fixing; the
    // proxy's job is to say so clearly rather than hang the caller.
    onError(`forward failed: ${err.message}`);
    if (!res.headersSent) {
      res.writeHead(502, { 'content-type': 'application/json' });
    }
    res.end(JSON.stringify({ code: 'unavailable', message: 'the engine is not running' }));
  });

  req.pipe(upstream);
}

/** Serve a file from the client directory, or `index.html` for a route. */
function serveStatic(
  req,
  res,
  opts,
) {
  const url = new URL(req.url ?? '/', 'http://localhost');
  // `normalize` collapses `..`, so a crafted path cannot escape the directory.
  const rel = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, '');
  let file = resolve(join(opts.clientDir, rel));

  if (!file.startsWith(resolve(opts.clientDir))) {
    res.writeHead(403).end('forbidden');
    return;
  }

  const exists = existsSync(file) && statSync(file).isFile();
  if (!exists) {
    // A path with an extension that is not there is a genuine 404; a path
    // without one is a client-side route, which the app's router handles.
    if (extname(file) !== '') {
      res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
      return;
    }
    file = join(opts.clientDir, 'index.html');
    if (!existsSync(file)) {
      res.writeHead(503, { 'content-type': 'text/plain' });
      res.end('The client has not been built yet. Run `pnpm supervisor` and wait for the build.');
      return;
    }
  }

  const type = MIME[extname(file).toLowerCase()] ?? 'application/octet-stream';
  // The service worker and index must never be cached, or a deploy is invisible
  // until the user clears storage. Hashed assets can be cached forever.
  const immutable = /\/assets\//.test(file) || /workbox-/.test(file);
  res.writeHead(200, {
    'content-type': type,
    'cache-control': immutable
      ? 'public, max-age=31536000, immutable'
      : 'no-cache, must-revalidate',
  });
  createReadStream(file).pipe(res);
}


/** Start the proxy. */
export function startProxy(opts) {
  const onError = opts.onError ?? (() => {});

  const server = createServer((req, res) => {
    if ((req.url ?? '').startsWith(ENGINE_PREFIX)) {
      forward(req, res, opts, onError);
      return;
    }
    serveStatic(req, res, opts);
  });

  return new Promise((resolvePromise, reject) => {
    server.on('error', reject);
    server.listen(opts.port, opts.host, () => {
      resolvePromise({
        port: opts.port,
        close: () =>
          new Promise<void>((done) => {
            server.close(() => done());
          }),
      });
    });
  });
}
