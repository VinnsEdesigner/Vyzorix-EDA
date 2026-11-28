import { spawn } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
const SKIP_DIRS = /* @__PURE__ */ new Set(["node_modules", "dist", "gen", ".git", "build"]);
function newestMtime(dir) {
  let newest = 0;
  const walk = (d) => {
    let entries;
    try {
      entries = readdirSync(d);
    } catch {
      return;
    }
    for (const e of entries) {
      if (SKIP_DIRS.has(e)) continue;
      const p = join(d, e);
      let st;
      try {
        st = statSync(p);
      } catch {
        continue;
      }
      if (st.isDirectory()) walk(p);
      else if (st.mtimeMs > newest) newest = st.mtimeMs;
    }
  };
  walk(dir);
  return newest;
}
function isStale(target, root) {
  const out = resolve(root, target.output);
  if (!existsSync(out)) return true;
  const outTime = statSync(out).mtimeMs;
  for (const s of target.sources) {
    if (newestMtime(resolve(root, s)) > outTime) return true;
  }
  return false;
}
function run(command, args, cwd, log) {
  return new Promise((resolvePromise, reject) => {
    log(`$ ${command} ${args.join(" ")}`);
    const child = spawn(command, [...args], { cwd, stdio: ["ignore", "pipe", "pipe"] });
    const tail = (stream) => {
      let buf = "";
      stream.setEncoding("utf8");
      stream.on("data", (c) => {
        buf += c;
        const lines = buf.split("\n");
        buf = lines.pop() ?? "";
        for (const l of lines) if (l.trim() !== "") log(l);
      });
      stream.on("end", () => {
        if (buf.trim() !== "") log(buf);
      });
    };
    if (child.stdout) tail(child.stdout);
    if (child.stderr) tail(child.stderr);
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) resolvePromise();
      else reject(new Error(`${command} exited ${code}`));
    });
  });
}
async function ensureBuilt(targets, root, log) {
  if (!existsSync(join(root, "node_modules"))) {
    throw new Error(
      "node_modules is missing. Run `pnpm install` first -- the supervisor does not install dependencies."
    );
  }
  const built = [];
  const skipped = [];
  for (const t of targets) {
    if (!isStale(t, root)) {
      skipped.push(t.name);
      log(`${t.name}: up to date`);
      continue;
    }
    log(`${t.name}: building (output missing or older than its sources)`);
    const started = Date.now();
    await run(t.command, t.args, root, (l) => log(`  ${l}`));
    log(`${t.name}: built in ${((Date.now() - started) / 1e3).toFixed(1)}s`);
    built.push(t.name);
  }
  return { built, skipped };
}
export {
  ensureBuilt,
  isStale,
  newestMtime
};
