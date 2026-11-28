# Vyzorix EDA

**KiCad-compatible electronics design in a browser tab. Nothing to install.**

**[What's new (changelog) →](./CHANGELOG.md)** ·
**[How it is built →](./WHY-TYPESCRIPT.md)** ·
**[Repo structure →](./STRUCTURE.md)** ·
**[Licensing and attribution →](./NOTICE.md)**

Vyzorix EDA is a fork of [ZiroEDA Designer](https://github.com/ZiroEDA/ziro-designer),
which is itself an open-source, browser-native port of KiCad 10. It reads and
writes KiCad's native files directly, so a `.kicad_pro` made on the desktop
opens here with no import step, and a project saved here opens back in KiCad
unchanged.

## What this fork changes

This fork keeps ZiroEDA's KiCad port and changes the parts needed to run it as
a self-contained, self-hosted application:

- **Renders at every viewport width.** ZiroEDA refuses to run on phones and
  small tablets (a "needs a bigger screen" gate); this fork removes that gate
  and adds a narrow-viewport CSS layer, so the project manager and editors are
  reachable at phone width. The editors still assume a pointer — this makes
  them reachable, not yet comfortable.
- **SQLite instead of a hosted database.** The hosted database is gone. Projects, blobs,
  membership and settings live in a local SQLite file owned by a small
  daemon (`daemon/`), reached over loopback. The `CloudBackend` interface the
  app already used is unchanged, so the store, sync and membership logic did
  not have to be rewritten. The app still runs fully local-first with no
  daemon at all (projects in IndexedDB).
- **No account system.** Sign-up, sign-in, password reset and the wrapped-key
  table belonged to the hosted auth service. With it removed there is no hosted
  account; `authConfig.ts` reports accounts as unavailable and the app uses its
  signed-out path, which it always supported.
- **Rebranded.** Product name, package scope (`@vyzorix/*`), storage keys and
  the translation catalogue.

Because of the last two, the end-to-end-encryption story in the upstream docs
does not apply to this build: with no account server there is no wrapped-key
table to hold, and a local database is protected by the filesystem, not by
client-side keys. See [NOTICE.md](./NOTICE.md) for what came from where.

Vyzorix EDA **extends the KiCad ecosystem; it does not replace KiCad.** For very
large, heavy designs, desktop KiCad is the right tool. Vyzorix EDA is for
everything around it: small and medium projects, working from any machine,
reviewing a board without installing anything. Projects are ordinary KiCad
files you can take back to the desktop at any time; in this fork they live on
your own machine, in the browser's local store or in a local SQLite file.

> Vyzorix EDA is an independent project. It is **not** affiliated with or endorsed
> by the KiCad project; "KiCad" is a trademark of its respective owners. See
> [PHILOSOPHY.md](./PHILOSOPHY.md) for how we relate to it.

## Who it is for

- **Students and labs.** College lab PCs and Chromebooks where you cannot
  install software. Open a tab and design.
- **Teams and reviewers.** Send a link instead of a zip; the other side opens
  the real project, not a screenshot.
- **KiCad users away from their desk.** Open, check and edit the same
  projects from any machine, then carry on in desktop KiCad.
- **Anyone browsing open hardware.** Open any public KiCad project on GitHub
  straight from its address.

## What works today

| | |
|---|---|
| **Schematic editor** | KiCad's eeschema: symbols, wires, buses, labels, hierarchical sheets, annotation, ERC, symbol fields table, plot and print |
| **PCB editor** | KiCad's pcbnew: footprints, interactive router, zones with KiCad's own fill algorithm, DRC, board setup, 3D viewer, plotting and fabrication outputs |
| **Library editors** | Symbol editor, footprint editor, Assign Footprints (CvPcb) |
| **Other KiCad tools** | Gerber viewer, PCB calculator, image converter, drawing sheet editor |
| **Libraries** | KiCad's official symbol, footprint and 3D model libraries, served from the cloud |
| **Cloud projects** | End-to-end encrypted; open them from any device; share with collaborators by invite or link; export as ordinary KiCad files at any time |
| **Open from GitHub** | Any public repository's KiCad project opens read-only, with "Save a copy" to make it yours |

The port is ongoing and some dialogs and rarely used tools are not there yet.
If something you rely on is missing, [open an issue](https://github.com/VinnsEdesigner/Vyzorix-EDA/issues/new).

### Add an "Open in Vyzorix EDA" badge to your KiCad repository

Let visitors open your public KiCad project in their browser with one click.
Paste this into your README, with your own owner and repository name:

```markdown
[![Open in Vyzorix EDA](https://img.shields.io/badge/Open%20in-Vyzorix%20EDA-2f6feb)](./README.md)
```

## Screenshots

| | |
|---|---|
| ![The PCB editor with a four-layer ESP32 board](docs/public/screenshots/pcb.jpg) | ![The schematic editor with the CM5 Minima carrier board](docs/public/screenshots/schematic.jpg) |
| The PCB editor (open this board) | The schematic editor (open it) |
| ![The 3D viewer](docs/public/screenshots/3d.jpg) | ![A GitHub project opened from its address](docs/public/screenshots/github.jpg) |
| The 3D viewer | Cynthion, opened from its GitHub address |

## Your designs stay yours: end-to-end encryption

Cloud projects are encrypted **in your browser, before upload**, with a key the
server never sees. What we store is ciphertext; there is no master key on our
side that opens it.

- Every project has its own random key. Board files, schematics, file names and
  the project's metadata are all encrypted with it (AES-256-GCM).
- The project key is wrapped under your account key. Your account key is
  wrapped twice: once by a key derived from your password (Argon2id), once by a
  **recovery key** shown to you once at sign-up. Your password itself never
  reaches the server.
- Sharing a project seals only its key to the collaborator's public key
  (ECDH P-256), so sharing never re-encrypts or exposes the boards.
- Live collaboration traffic (edits, cursors, selections) travels under the
  same project key.
- All of it uses the browser's built-in Web Crypto, so the whole scheme is in
  this repository for anyone to audit.

The trade-off is real: lose both your password and your recovery key and your
encrypted projects cannot be recovered by anyone, including us.
Plain-language details: [docs/security.md](./docs/security.md). Design and
reasoning: [docs/encryption-design.md](./docs/encryption-design.md).

## How it is built

Vyzorix EDA is a **TypeScript port of KiCad's C++ source**, mirrored file for file
(`eeschema/`, `pcbnew/`, `common/`, `libs/` …) against the KiCad 10.0.6 tag, so
behaviour can be checked against the original line by line. KiCad's own
`kicad-cli` is used as a test oracle: our file writers, zone fills and plots are
compared against what KiCad itself produces.

**Why a translation, and not KiCad compiled to WebAssembly?** KiCad's own code
is TypeScript here, all of it, so the app loads in pieces and behaves like any
web page, and encryption, sharing and collaboration work on the design
directly. The heavy outside libraries KiCad links to (OpenCASCADE for STEP
models, zstd) are compiled to WebAssembly, as is Argon2 for encryption keys.
The port follows KiCad's stable releases and is checked against KiCad's own
`kicad-cli`. Compiling all of KiCad is possible too, and
[PCBJam](https://github.com/PCBJam/pcbjam) does that.
The full reasoning, with numbers, is in **[WHY-TYPESCRIPT.md](./WHY-TYPESCRIPT.md)**.

| Concern | Choice |
| --- | --- |
| Language | TypeScript |
| UI | React, with KiCad's wxWidgets dialogs rebuilt to the same layout |
| 2D rendering | WebGL, with KiCad's own stroke and outline fonts |
| 3D viewer | three.js |
| WebAssembly | OpenCASCADE for STEP/IGES, zstd, Argon2id |
| Auth, cloud, realtime | Local SQLite daemon (hosted service removed) |
| Crash reporting | Sentry (opt-out, scrubbed) |
| Build / monorepo | Vite + pnpm workspaces |
| Tests | Vitest (1,500+ test files), mutation-tested |

```
Vyzorix-EDA/
  designer/          # the app: launcher, editor frames, cloud sync, encryption
  eeschema/          # schematic engine (port of KiCad's eeschema/)
  pcbnew/            # board engine (port of KiCad's pcbnew/)
  common/            # shared KiCad classes: shapes, text, units, plotters, widgets
  libs/              # kimath, core, sexpr (lossless S-expression parser)
  gerbview/ cvpcb/ pcb_calculator/ pagelayout_editor/ bitmap2component/
  qa/                # unit tests (qa/unittests/<module>) + fixtures
```

See **[STRUCTURE.md](./STRUCTURE.md)** for the full map and conventions.

## Run it locally

```bash
pnpm install
pnpm -C designer dev      # http://localhost:5173
pnpm -C designer build    # typecheck + production build
pnpm -r test              # all unit tests
pnpm -r typecheck
```

For development, a clone starts with no configuration. Projects are saved in
the browser (IndexedDB) and everything works signed out.

| Variable | Effect when unset |
| --- | --- |
| `VITE_SQLITE_API_URL` | No daemon: projects stay in IndexedDB only |
| `VITE_SENTRY_DSN` | Crash reporting disabled |
| `VITE_RELEASE` | Falls back to the build's git SHA |
| `SENTRY_ORG`, `SENTRY_PROJECT` | Source maps not uploaded (set in `vercel.json`) |
| `SENTRY_AUTH_TOKEN` | Source maps not uploaded (secret, dashboard only) |
| `SENTRY_URL` | Defaults to `https://de.sentry.io/` |

## Storage: the local SQLite daemon

There is no hosted database. Project storage can be a local SQLite file served
by a small daemon on the same machine:

```bash
pnpm daemon:build                 # bundle the backend (esbuild)
node --experimental-sqlite daemon/daemon.mjs   # Node 22.5+, or plain node on 24+
```

It prints the database path, the token file and the endpoint, and binds
`127.0.0.1` only. Point the app at it with:

```bash
# designer/.env.local
VITE_SQLITE_API_URL=http://127.0.0.1:7717
```

The daemon mints a bearer token at first run (written `0600` beside the
database) and rejects every request without it. The token is what authorises —
any page on any origin can reach a loopback port, so the address alone is not a
security boundary.

What the daemon reproduces from the schema it replaced, because callers depend on
it: compare-and-swap on `version` (two devices cannot silently overwrite each
other), server-stamped `updated_at`, per-write version bumps, and
ownership-scoped reads. Tests: `qa/unittests/designer/sqlite_backend.test.ts`.

### Cloud sync design

- **Content-addressed, encrypted blobs.** Each file is stored under the hash of
  its plaintext as `iv‖ciphertext`, so an upload only ever adds, a download is
  verified after decryption, and earlier versions stay restorable.
- **Commit last.** Every blob is stored and confirmed present before the
  project row that references it is written, so a failed push changes nothing.
- **Compare-and-swap on the version.** Two devices cannot silently overwrite
  each other's work.
- **One transport interface** (`designer/src/cloud/backend.ts`); only a backend
  module (`sqliteBackend.ts`, or `sqliteHttpBackend.ts` for the daemon) touches
  storage, so the sync logic is fully testable.

### Crash reporting

Opt-out (Preferences → Common → Privacy). Reports are scrubbed in
`designer/src/telemetry/scrub.ts`: file names and URL query strings are
removed, and no account or IP address is attached. Tracing, session replay and
profiling are off: this collects stack traces to fix bugs, not usage
analytics. Source maps are uploaded to Sentry and never deployed.

## License

GPL-3.0-or-later, the same as KiCad. See [LICENSE](./LICENSE).

Much of the engine is a TypeScript port of KiCad's C++, the icons are KiCad's,
and the symbol, footprint and 3D model libraries are KiCad's official
libraries. Code and icons are GPL; the libraries are CC-BY-SA 4.0 with the
KiCad library exception. Full attribution: [NOTICE.md](./NOTICE.md).

## Contact

Questions, bugs or collaboration: [open an issue](https://github.com/VinnsEdesigner/Vyzorix-EDA/issues/new),
or start a discussion on this repository.
