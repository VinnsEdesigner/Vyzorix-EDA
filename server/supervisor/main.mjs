import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ensureBuilt } from "./build.mjs";
import { startProxy, ENGINE_PREFIX } from "./proxy.mjs";
import { Supervisor } from "./supervisor.mjs";
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}
const flag = (name) => process.argv.includes(`--${name}`);
const PORT = Number(arg("port", "8080"));
const HOST = arg("host", "0.0.0.0");
const ENGINE_PORT = Number(arg("engine-port", "7718"));
const ENGINE_HOST = "127.0.0.1";
const SKIP_BUILD = flag("no-build");
const VERBOSE = flag("verbose");
const log = (line) => {
  console.log(`[${(/* @__PURE__ */ new Date()).toISOString()}] [supervisor] ${line}`);
};
const supervisor = new Supervisor(VERBOSE);
async function main() {
  log(`root: ${ROOT}`);
  if (!SKIP_BUILD) {
    log("checking builds");
    const { built, skipped } = await ensureBuilt(
      [
        {
          name: "engine",
          output: "server/engine/bundle.cjs",
          // NOT `server/engine`: the bundle lives there, so listing it makes the
          // output newer than itself and it rebuilds on every start. The inputs
          // are the engine packages and the proto, plus the two files beside it.
          sources: [
            "server/engine/sessions.ts",
            "server/engine/service.ts",
            "server/engine/entry.ts",
            "pcbnew",
            "eeschema",
            "common",
            "libs",
            "include",
            "proto"
          ],
          command: "node",
          // Reuse the package script so there is one definition of the build.
          args: ["-e", "require('child_process').execSync('pnpm engine:build',{stdio:'inherit'})"]
        },
        {
          name: "client",
          output: "designer/dist/index.html",
          sources: ["designer/src", "eeschema", "pcbnew", "common", "libs", "external", "include"],
          command: "node",
          args: [
            "-e",
            "require('child_process').execSync('pnpm -C designer build',{stdio:'inherit'})"
          ]
        }
      ],
      ROOT,
      log
    );
    if (built.length === 0) log(`all builds up to date (${skipped.join(", ")})`);
  } else {
    log("--no-build: using whatever is already built");
  }
  supervisor.start({
    name: "engine",
    command: "node",
    args: ["server/engine/main.mjs", "--port", String(ENGINE_PORT), "--host", ENGINE_HOST],
    cwd: ROOT,
    logFile: resolve(ROOT, "server/logs/engine.log"),
    // It must survive a little while to count; a crash inside this
    // window is a failure and backs off rather than looping.
    healthyAfterMs: 15e3
  });
  const deadline = Date.now() + 3e4;
  for (; ; ) {
    try {
      await fetch(`http://${ENGINE_HOST}:${ENGINE_PORT}/`, { method: "POST", body: "{}" });
      break;
    } catch {
      if (Date.now() > deadline) {
        log(
          "engine did not come up within 30s; starting the proxy anyway (it will 502 until it does)"
        );
        break;
      }
      await new Promise((r) => setTimeout(r, 300));
    }
  }
  const proxy = await startProxy({
    port: PORT,
    host: HOST,
    clientDir: resolve(ROOT, "designer/dist"),
    engineHost: ENGINE_HOST,
    enginePort: ENGINE_PORT,
    onError: (m) => log(m)
  });
  log(`ready: http://${HOST === "0.0.0.0" ? "localhost" : HOST}:${PORT}/`);
  log(`  app    : /`);
  log(`  engine : ${ENGINE_PREFIX} -> http://${ENGINE_HOST}:${ENGINE_PORT}`);
  log(`  logs   : server/logs/engine.log`);
  let stopping = false;
  const stop = async (signal) => {
    if (stopping) return;
    stopping = true;
    log(`${signal}: shutting down`);
    await proxy.close();
    await supervisor.shutdown();
    log("stopped");
    process.exit(0);
  };
  process.on("SIGINT", () => void stop("SIGINT"));
  process.on("SIGTERM", () => void stop("SIGTERM"));
}
main().catch((e) => {
  console.error(`[supervisor] fatal: ${e instanceof Error ? e.message : String(e)}`);
  void supervisor.shutdown().finally(() => process.exit(1));
});
