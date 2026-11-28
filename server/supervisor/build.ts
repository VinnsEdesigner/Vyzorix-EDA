// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
/**
 * Build-on-demand: produce the client and the engine when they are missing or
 * out of date.
 *
 * ### Why staleness, not just presence
 *
 * A build that only runs when its output is absent is a build that goes stale
 * silently: you edit a source file, restart, and the old bundle runs. So each
 * output is compared against the newest source it is built from. A touch is
 * enough to trigger a rebuild; an unchanged tree costs one directory walk.
 *
 * ### Why sequential and not parallel
 *
 * The two builds share `node_modules` and both drive esbuild. Running them at
 * once mostly works and occasionally does not, and "occasionally" is the worst
 * property a build system can have. Sequential costs a few seconds and is
 * predictable.
 *
 * ### What it will not do
 *
 * It will not install dependencies. `pnpm install` is a network operation with
 * its own failure modes, and a supervisor that silently tries to install things
 * at startup is a supervisor that can hang for minutes on a bad connection. If
 * `node_modules` is missing it says so and stops.
 */

import { spawn } from 'node:child_process';
import { existsSync, readdirSync, statSync, type Stats } from 'node:fs';
import { join, resolve } from 'node:path';

const SKIP_DIRS = new Set(['node_modules', 'dist', 'gen', '.git', 'build']);

/** The newest mtime under `dir`, recursively. 0 when it does not exist. */
export function newestMtime(dir) {
  let newest = 0;
  const walk = (d) => {
    let entries: string[];
    try {
      entries = readdirSync(d);
    } catch {
      return;
    }
    for (const e of entries) {
      if (SKIP_DIRS.has(e)) continue;
      const p = join(d, e);
      let st: Stats;
      try {
        st = statSync(p);
      } catch {
        // A file that vanished mid-walk is not stale-relevant; skip it rather
        // than failing the whole staleness check on a race with a build.
        continue;
      }
      if (st.isDirectory()) walk(p);
      else if (st.mtimeMs > newest) newest = st.mtimeMs;
    }
  };
  walk(dir);
  return newest;
}

/** True when the output is missing or older than any of its sources. */
export function isStale(target, root) {
  const out = resolve(root, target.output);
  if (!existsSync(out)) return true;
  const outTime = statSync(out).mtimeMs;
  for (const s of target.sources) {
    if (newestMtime(resolve(root, s)) > outTime) return true;
  }
  return false;
}

/** Run a command to completion, streaming its output through `log`. */
function run(
  command: string,
  args: readonly string[],
  cwd: string,
  log: (line: string) => void,
): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    log(`$ ${command} ${args.join(' ')}`);
    const child = spawn(command, [...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    const tail = (stream) => {
      let buf = '';
      stream.setEncoding('utf8');
      stream.on('data', (c) => {
        buf += c;
        const lines = buf.split('\n');
        buf = lines.pop() ?? '';
        for (const l of lines) if (l.trim() !== '') log(l);
      });
      stream.on('end', () => {
        if (buf.trim() !== '') log(buf);
      });
    };
    if (child.stdout) tail(child.stdout);
    if (child.stderr) tail(child.stderr);
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code === 0) resolvePromise();
      else reject(new Error(`${command} exited ${code}`));
    });
  });
}

/**
 * Ensure every target is built.
 *
 * Throws on the first failure rather than continuing: a supervisor that starts
 * a service against a half-built tree is worse than one that refuses to start.
 */
export async function ensureBuilt(
  targets,
  root,
  log: (line) => void,
): Promise<{ built: string[]; skipped: string[] }> {
  if (!existsSync(join(root, 'node_modules'))) {
    throw new Error(
      'node_modules is missing. Run `pnpm install` first -- the supervisor does not install dependencies.',
    );
  }

  const built: string[] = [];
  const skipped: string[] = [];

  for (const t of targets) {
    if (!isStale(t, root)) {
      skipped.push(t.name);
      log(`${t.name}: up to date`);
      continue;
    }
    log(`${t.name}: building (output missing or older than its sources)`);
    const started = Date.now();
    await run(t.command, t.args, root, (l) => log(`  ${l}`));
    log(`${t.name}: built in ${((Date.now() - started) / 1000).toFixed(1)}s`);
    built.push(t.name);
  }

  return { built, skipped };
}
