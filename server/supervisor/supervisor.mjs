import { spawn } from "node:child_process";
import { createWriteStream, mkdirSync } from "node:fs";
import { dirname } from "node:path";
const DEFAULT_HEALTHY_AFTER_MS = 1e4;
const MAX_BACKOFF_MS = 3e4;
function stamp(name, line) {
  return `[${(/* @__PURE__ */ new Date()).toISOString()}] [${name}] ${line}`;
}
function backoffMs(failures) {
  const base = Math.min(1e3 * 2 ** Math.max(0, failures - 1), MAX_BACKOFF_MS);
  return base + Math.floor(Math.random() * 250);
}
class Supervisor {
  constructor(verbose = false) {
    this.verbose = verbose;
  }
  children = /* @__PURE__ */ new Map();
  shuttingDown = false;
  /** Start a child and keep it running. */
  start(spec) {
    mkdirSync(dirname(spec.logFile), { recursive: true });
    const log = createWriteStream(spec.logFile, { flags: "a" });
    const sup = {
      spec,
      child: null,
      failures: 0,
      startedAt: 0,
      restarting: false,
      stopping: false,
      log
    };
    this.children.set(spec.name, sup);
    this.spawn(sup);
  }
  spawn(sup) {
    if (this.shuttingDown) return;
    const { spec } = sup;
    const child = spawn(spec.command, [...spec.args], {
      cwd: spec.cwd,
      env: { ...process.env, ...spec.env },
      stdio: ["ignore", "pipe", "pipe"]
    });
    sup.child = child;
    sup.startedAt = Date.now();
    const write = (line) => {
      const text = stamp(spec.name, line);
      sup.log.write(`${text}
`);
      if (this.verbose) console.log(text);
    };
    const tail = (stream) => {
      let buf = "";
      stream.setEncoding("utf8");
      stream.on("data", (chunk) => {
        buf += chunk;
        const lines = buf.split("\n");
        buf = lines.pop() ?? "";
        for (const l of lines) if (l !== "") write(l);
      });
      stream.on("end", () => {
        if (buf !== "") write(buf);
      });
    };
    if (child.stdout) tail(child.stdout);
    if (child.stderr) tail(child.stderr);
    child.on("error", (err) => {
      write(`spawn error: ${err.message}`);
    });
    child.on("exit", (code, signal) => {
      sup.child = null;
      if (sup.stopping || this.shuttingDown) {
        write(`stopped (code ${code}, signal ${signal})`);
        return;
      }
      const uptime = Date.now() - sup.startedAt;
      const healthyAfter = spec.healthyAfterMs ?? DEFAULT_HEALTHY_AFTER_MS;
      const wasHealthy = uptime >= healthyAfter;
      write(
        `exited (code ${code}, signal ${signal}) after ${(uptime / 1e3).toFixed(1)}s` + (wasHealthy ? "" : " -- treating as a failure")
      );
      if (wasHealthy) sup.failures = 0;
      sup.failures += 1;
      const delay = backoffMs(sup.failures);
      write(`restarting in ${delay} ms (failure ${sup.failures})`);
      setTimeout(() => this.spawn(sup), delay);
    });
  }
  /** Stop one child deliberately. */
  stop(name, signal = "SIGTERM") {
    const sup = this.children.get(name);
    if (!sup?.child) return;
    sup.stopping = true;
    sup.child.kill(signal);
  }
  /** Stop everything and flush the logs. */
  async shutdown(timeoutMs = 8e3) {
    this.shuttingDown = true;
    const waits = [];
    for (const sup of this.children.values()) {
      const child = sup.child;
      if (!child) {
        sup.log.end();
        continue;
      }
      sup.stopping = true;
      waits.push(
        new Promise((resolve) => {
          const done = () => resolve();
          child.once("exit", done);
          child.kill("SIGTERM");
          setTimeout(() => {
            if (sup.child) child.kill("SIGKILL");
            resolve();
          }, timeoutMs);
        }).then(() => sup.log.end())
      );
    }
    await Promise.all(waits);
  }
  /** The pids, for a health line or a test. */
  pids() {
    const out = {};
    for (const [name, sup] of this.children) out[name] = sup.child?.pid ?? null;
    return out;
  }
}
export {
  Supervisor,
  backoffMs
};
