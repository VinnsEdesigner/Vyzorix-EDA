// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
/**
 * The child process supervisor.
 *
 * ### What it owns
 *
 * One long-lived process (`node server/engine/main.mjs`) and, later, whatever
 * else the deployment needs. It keeps it running: a crash is a restart after a
 * backoff, not a dead service. Everything it prints is captured, prefixed and
 * timestamped, so two children's output does not interleave into nonsense.
 *
 * ### Why backoff and not a tight restart loop
 *
 * A child that dies instantly will die instantly again. Restarting it in a loop
 * burns a core and fills the log with the same stack trace. So the delay grows
 * on each failure within a window and resets only once the child has stayed up
 * long enough to be considered healthy -- the standard rule, and the one that
 * makes a crash-looping child visible rather than noisy.
 *
 * ### Why a child and not a module
 *
 * The engine parses boards and runs DRC on the same thread that serves RPCs.
 * In-process, a bad board can take the whole application down with it;
 * child, it takes the child, and the supervisor brings it back. That isolation
 * is the entire argument for a supervisor, and it is why this file exists
 * rather than the proxy just `import`ing the service.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { createWriteStream, mkdirSync, type WriteStream } from 'node:fs';
import { dirname } from 'node:path';



const DEFAULT_HEALTHY_AFTER_MS = 10_000;
const MAX_BACKOFF_MS = 30_000;

/** `[2026-11-28T01:23:45.678Z] [engine] line`, one per line. */
function stamp(name, line) {
  return `[${new Date().toISOString()}] [${name}] ${line}`;
}

/**
 * Backoff for the Nth consecutive failure: 1s, 2s, 4s ... capped at 30s.
 *
 * Capped rather than unbounded because a child that is *sometimes* fine (a bad
 * board that crashes the parser, say) should still come back reasonably soon
 * after a good run, and the failure counter resets on health anyway.
 */
export function backoffMs(failures) {
  const base = Math.min(1000 * 2 ** Math.max(0, failures - 1), MAX_BACKOFF_MS);
  // A little jitter, so two children that died together do not restart together.
  return base + Math.floor(Math.random() * 250);
}

export class Supervisor {
  private readonly children = new Map<string, Supervised>();
  private shuttingDown = false;

  constructor(private readonly verbose = false) {}

  /** Start a child and keep it running. */
  start(spec): void {
    mkdirSync(dirname(spec.logFile), { recursive: true });
    const log = createWriteStream(spec.logFile, { flags: 'a' });
    const sup = {
      spec,
      child: null,
      failures: 0,
      startedAt: 0,
      restarting: false,
      stopping: false,
      log,
    };
    this.children.set(spec.name, sup);
    this.spawn(sup);
  }

  private spawn(sup): void {
    if (this.shuttingDown) return;
    const { spec } = sup;

    const child = spawn(spec.command, [...spec.args], {
      cwd: spec.cwd,
      env: { ...process.env, ...spec.env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    sup.child = child;
    sup.startedAt = Date.now();

    const write = (line) => {
      const text = stamp(spec.name, line);
      sup.log.write(`${text}\n`);
      if (this.verbose) console.log(text);
    };

    // Children print whole lines; a chunk boundary is not a line boundary, so
    // buffer until a newline rather than logging half-lines.
    const tail = (stream) => {
      let buf = '';
      stream.setEncoding('utf8');
      stream.on('data', (chunk) => {
        buf += chunk;
        const lines = buf.split('\n');
        buf = lines.pop() ?? '';
        for (const l of lines) if (l !== '') write(l);
      });
      stream.on('end', () => {
        if (buf !== '') write(buf);
      });
    };
    if (child.stdout) tail(child.stdout);
    if (child.stderr) tail(child.stderr);

    child.on('error', (err) => {
      write(`spawn error: ${err.message}`);
    });

    child.on('exit', (code, signal) => {
      sup.child = null;
      if (sup.stopping || this.shuttingDown) {
        write(`stopped (code ${code}, signal ${signal})`);
        return;
      }

      const uptime = Date.now() - sup.startedAt;
      const healthyAfter = spec.healthyAfterMs ?? DEFAULT_HEALTHY_AFTER_MS;
      const wasHealthy = uptime >= healthyAfter;

      write(
        `exited (code ${code}, signal ${signal}) after ${(uptime / 1000).toFixed(1)}s` +
          (wasHealthy ? '' : ' -- treating as a failure'),
      );

      if (wasHealthy) sup.failures = 0;
      sup.failures += 1;

      const delay = backoffMs(sup.failures);
      write(`restarting in ${delay} ms (failure ${sup.failures})`);
      setTimeout(() => this.spawn(sup), delay);
    });
  }

  /** Stop one child deliberately. */
  stop(name, signal = 'SIGTERM'): void {
    const sup = this.children.get(name);
    if (!sup?.child) return;
    sup.stopping = true;
    sup.child.kill(signal);
  }

  /** Stop everything and flush the logs. */
  async shutdown(timeoutMs = 8000) {
    this.shuttingDown = true;
    const waits: Promise<void>[] = [];

    for (const sup of this.children.values()) {
      const child = sup.child;
      if (!child) {
        sup.log.end();
        continue;
      }
      sup.stopping = true;
      waits.push(
        new Promise<void>((resolve) => {
          const done = () => resolve();
          child.once('exit', done);
          child.kill('SIGTERM');
          // A child that ignores SIGTERM gets SIGKILL after the grace period,
          // because a supervisor that cannot stop its children is not one.
          setTimeout(() => {
            if (sup.child) child.kill('SIGKILL');
            resolve();
          }, timeoutMs);
        }).then(() => sup.log.end()),
      );
    }

    await Promise.all(waits);
  }

  /** The pids, for a health line or a test. */
  pids(): Record<string, number | null> {
    const out = {};
    for (const [name, sup] of this.children) out[name] = sup.child?.pid ?? null;
    return out;
  }
}
