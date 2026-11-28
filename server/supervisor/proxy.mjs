import { createServer } from "node:http";
import { request as httpRequest } from "node:http";
import { createReadStream, existsSync, statSync } from "node:fs";
import { extname, join, normalize, resolve } from "node:path";
const ENGINE_PREFIX = "/engine";
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".wasm": "application/wasm",
  ".map": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8"
};
function forward(req, res, opts, onError) {
  const url = req.url ?? "/";
  const target = url.slice(ENGINE_PREFIX.length) || "/";
  const upstream = httpRequest(
    {
      host: opts.engineHost,
      port: opts.enginePort,
      method: req.method,
      path: target,
      headers: { ...req.headers, host: `${opts.engineHost}:${opts.enginePort}` }
    },
    (up) => {
      res.writeHead(up.statusCode ?? 502, up.headers);
      up.pipe(res);
    }
  );
  upstream.on("error", (err) => {
    onError(`forward failed: ${err.message}`);
    if (!res.headersSent) {
      res.writeHead(502, { "content-type": "application/json" });
    }
    res.end(JSON.stringify({ code: "unavailable", message: "the engine is not running" }));
  });
  req.pipe(upstream);
}
function serveStatic(req, res, opts) {
  const url = new URL(req.url ?? "/", "http://localhost");
  const rel = normalize(decodeURIComponent(url.pathname)).replace(/^(\.\.[/\\])+/, "");
  let file = resolve(join(opts.clientDir, rel));
  if (!file.startsWith(resolve(opts.clientDir))) {
    res.writeHead(403).end("forbidden");
    return;
  }
  const exists = existsSync(file) && statSync(file).isFile();
  if (!exists) {
    if (extname(file) !== "") {
      res.writeHead(404, { "content-type": "text/plain" }).end("not found");
      return;
    }
    file = join(opts.clientDir, "index.html");
    if (!existsSync(file)) {
      res.writeHead(503, { "content-type": "text/plain" });
      res.end("The client has not been built yet. Run `pnpm supervisor` and wait for the build.");
      return;
    }
  }
  const type = MIME[extname(file).toLowerCase()] ?? "application/octet-stream";
  const immutable = /\/assets\//.test(file) || /workbox-/.test(file);
  res.writeHead(200, {
    "content-type": type,
    "cache-control": immutable ? "public, max-age=31536000, immutable" : "no-cache, must-revalidate"
  });
  createReadStream(file).pipe(res);
}
function startProxy(opts) {
  const onError = opts.onError ?? (() => {
  });
  const server = createServer((req, res) => {
    if ((req.url ?? "").startsWith(ENGINE_PREFIX)) {
      forward(req, res, opts, onError);
      return;
    }
    serveStatic(req, res, opts);
  });
  return new Promise((resolvePromise, reject) => {
    server.on("error", reject);
    server.listen(opts.port, opts.host, () => {
      resolvePromise({
        port: opts.port,
        close: () => new Promise((done) => {
          server.close(() => done());
        })
      });
    });
  });
}
export {
  ENGINE_PREFIX,
  startProxy
};
