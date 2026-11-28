// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * Loading the full OpenCASCADE build under Node.
 *
 * `3d-viewer/occt_tessellate.ts` loads `occt-import-js`, a reader-only kernel:
 * good enough to tessellate a model, useless for STEP writing because it has no
 * `STEPCAFControl_Writer`. Writing needs `opencascade.js`, the full 7.4 build,
 * whose 63 MB WASM only makes sense to load when someone actually exports.
 *
 * ### Why not a browser loader too
 *
 * The browser's asset URLs are a bundler question — the app already has them —
 * so `occ_kernel.ts` takes a loader function and this module is only the Node
 * one. That keeps `pcbnew/` (a browser package with no Node types) free of
 * `readFileSync`, while the kernel seam it *does* need stays there.
 *
 * ### Why the WASM is a buffer
 *
 * Emscripten's own fetch path `URL`-parses the filename, which throws under Node
 * for a plain filesystem path: `TypeError: Failed to parse URL`, several frames
 * inside generated code, pointing nowhere useful. Handing the bytes over as
 * `wasmBinary` skips that path entirely.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  type Occt,
  occKernel,
  type OccKernel,
  toCommonJsSource,
} from '@vyzorix/pcbnew/exporters/step/occ_kernel.js';

/**
 * Where the installed kernel is, resolved through the module resolver rather
 * than from the process's working directory.
 *
 * `process.cwd()` is wrong for a bundled server: a supervisor starts the engine
 * from wherever it likes, so a relative path works from the repo root and fails
 * everywhere else. `require.resolve` asks what `node_modules` actually says.
 */
export function defaultOcctDistDir(): string {
  return join(dirname(require.resolve('opencascade.js/package.json')), 'dist');
}

/**
 * Load the kernel from `distDir`, its JS as CommonJS and its WASM as a buffer.
 *
 * `createRequire` will not take a string of code, only a file, so the rewritten
 * loader is written to a temporary `.cjs`. The base URL for `createRequire` is a
 * real path because `import.meta.url` is empty once this module is bundled to
 * CommonJS, which the engine server's bundle is.
 */
export async function loadOcctNode(distDir: string): Promise<Occt> {
  const js = toCommonJsSource(readFileSync(join(distDir, 'opencascade.wasm.js'), 'utf8'));

  const cacheDir = join(tmpdir(), 'vyzorix-occt');
  mkdirSync(cacheDir, { recursive: true });
  const cjsPath = join(cacheDir, 'opencascade.wasm.cjs');
  writeFileSync(cjsPath, js);

  const req = createRequire(pathToFileURL(join(cacheDir, '.')).href);
  const factory = req(cjsPath) as (opts: { wasmBinary: Uint8Array }) => Promise<Occt>;

  return factory({ wasmBinary: readFileSync(join(distDir, 'opencascade.wasm.wasm')) });
}

/** The shared kernel, loaded from the installed package. */
export function nodeKernel(): Promise<OccKernel> {
  return occKernel(() => loadOcctNode(defaultOcctDistDir()));
}
