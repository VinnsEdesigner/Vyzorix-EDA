import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { sentryVitePlugin } from '@sentry/vite-plugin';
import { VitePWA } from 'vite-plugin-pwa';
import { execSync } from 'node:child_process';

function gitSha(short = false): string | undefined {
  try {
    return execSync(`git rev-parse ${short ? '--short ' : ''}HEAD`)
      .toString()
      .trim();
  } catch {
    return undefined; // building outside a checkout (a source tarball)
  }
}

// A short build stamp (git SHA + UTC time) so the running app can show exactly
// which deploy is loaded, this makes "am I on the latest build?" verifiable
// instead of guessing when behaviour looks stale.
function buildStamp(): string {
  const sha = gitSha(true);
  if (!sha) return 'dev';
  return `${sha} ${new Date().toISOString().slice(0, 16).replace('T', ' ')}Z`;
}

/**
 * The release identity shared by the running app and the uploaded source maps.
 *
 * Both sides must agree exactly or symbolication silently does nothing: Sentry
 * matches an incoming event's `release` against the release the maps were
 * uploaded under, and a mismatch just leaves the stack minified. So this value
 * is computed once here and used for both.
 *
 * Vercel does not run the build inside a git checkout, so its own commit SHA is
 * the only source there.
 */
const RELEASE: string = process.env.VERCEL_GIT_COMMIT_SHA ?? gitSha() ?? 'dev';

// Read by designer/src/telemetry/reporter.ts. Assigned rather than overwritten
// so an explicit VITE_RELEASE in the environment still wins.
process.env.VITE_RELEASE ??= RELEASE;

/**
 * Source maps are uploaded to Sentry and then deleted, never deployed.
 *
 * `sourcemap: 'hidden'` generates them without leaving a `//# sourceMappingURL`
 * comment in the bundle, so nothing advertises them, and
 * `filesToDeleteAfterUpload` removes them before the output directory ships.
 * Sentry gets readable stack traces; the public site never serves our source.
 *
 * The whole thing is off unless all three credentials are present. That keeps
 * `pnpm build` working for contributors and in CI, and, importantly, means a
 * build without the token emits no maps at all rather than emitting them and
 * quietly publishing them.
 */
const SENTRY_ORG = process.env.SENTRY_ORG;
const SENTRY_PROJECT = process.env.SENTRY_PROJECT;
const SENTRY_AUTH_TOKEN = process.env.SENTRY_AUTH_TOKEN;
const uploadMaps = !!(SENTRY_ORG && SENTRY_PROJECT && SENTRY_AUTH_TOKEN);

// On GitHub Pages the app is served from https://<user>.github.io/<repo>/, so the
// asset base must be the repo subpath. Locally it stays '/'. The CI workflow sets
// VITE_BASE=/pcb/.
export default defineConfig({
  base: process.env.VITE_BASE ?? '/',
  define: { __BUILD_STAMP__: JSON.stringify(buildStamp()) },
  build: {
    sourcemap: uploadMaps ? 'hidden' : false,
    /**
     * Maps without the sources inside them, on the one build that makes maps (Vercel's, which has
     * the Sentry token). `sourcesContent` is most of a map's weight, and with it the build ran the
     * container out of memory: on 11-18 one deploy shipped half a dist (site down an hour) and a
     * later one was stopped by vercel.json's output check. Sentry still maps every frame to its
     * file, line and function from `mappings` and `names`; it loses only the code shown beside it.
     */
    rollupOptions: { output: { sourcemapExcludeSources: uploadMaps } },
    /**
     * Bitmaps are files, as KiCad's are.
     *
     * Vite's default inlines any asset under 4 KB as a data: URI, and the
     * toolbar's 472 icons are all under it — so 799 KB of base64 SVG sat in
     * the entry chunk, downloaded and parsed before the sign-in screen could
     * paint, for icons nothing shows until an editor frame does. As files
     * they are hashed and immutable, precached by the worker, and fetched by
     * a frame when it first paints — which is at idle, since the frames warm
     * behind the manager (App.tsx, `warmFrames`). The entry drops by half.
     */
    assetsInlineLimit: 0,
  },
  /**
   * ES, not Vite's default IIFE.
   *
   * The OCCT worker (`3d-viewer/occt_worker.ts`) lazily imports the 7.6 MB
   * WASM kernel, and a lazy import is a code split. Rollup cannot emit a
   * split build as IIFE, so the default fails the whole build with "UMD and
   * IIFE output formats are not supported for code-splitting builds" — not at
   * dev time, only at `vite build`, which is why this arrived with the worker
   * and was found one commit later.
   *
   * Every browser that has `Worker` at all supports module workers, and the
   * loader falls back to the main thread where it does not.
   */
  worker: { format: 'es' },
  plugins: [
    react(),
    /**
     * The app is installed, not fetched.
     *
     * KiCad's editors are on disk; opening one never waits for a network. Ours
     * were downloaded on every visit — Vercel serves hashed chunks as
     * `max-age=0, must-revalidate` unless told otherwise (that is now
     * vercel.json's job) — and an editor nobody had opened yet was fetched the
     * moment they first asked for it, behind a "Loading the board editor..."
     * overlay. This service worker precaches every built chunk on the first
     * visit, so the second launch, and every editor in it, comes off disk with
     * no request at all, and the app works with the network down.
     *
     * `prompt`, not `autoUpdate`: a new deploy is *installed* in the background
     * but *activates* only once every tab of the old build is closed — the way
     * a desktop update applies at the next launch. `autoUpdate` would swap the
     * worker under a running editor, whose still-lazy chunks then hit the
     * network for hashes the new deploy no longer serves.
     */
    VitePWA({
      registerType: 'prompt',
      // registerSW.js as a separate script rather than inline: index.html carries
      // no CSP nonce and we want the register call to stay out of the entry.
      injectRegister: 'script-defer',
      manifest: {
        name: 'Vyzorix EDA',
        short_name: 'Vyzorix EDA',
        description: 'Browser-native, KiCad-compatible schematic and PCB design.',
        start_url: '/',
        display: 'standalone',
        // The chrome the shell paints while the first chunk loads. Matches the
        // mark's own ground in favicon.svg and the dark shell in ui/shell.css.
        background_color: '#18181b',
        theme_color: '#18181b',
        icons: [
          { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          {
            src: 'icons/icon-512-maskable.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      workbox: {
        // The code, and only the code. public/ also ships 50 MB of symbol
        // libraries, 5 MB of templates and the demo boards; those are data the
        // app fetches when a project needs them, and precaching them would turn
        // the first visit into a download of the whole library. Likewise the
        // 7.4 MB OCCT kernel is cached the first time a 3D view asks for it,
        // below, not up front.
        globPatterns: ['index.html', 'favicon.svg', 'icons/*.png', 'assets/**/*.{js,css,png,svg}'],
        // ...with exceptions, and the list below is the whole point of this
        // option existing here.
        //
        // The precache used to hold 178 files and 24 MB, most of which a first
        // visit does not need: two worker bundles (`render_worker` 2.9 MB,
        // `preload_worker` 1.3 MB), the 3D layer job (2.6 MB), the bitmap font
        // atlas (1.2 MB), and `pcb_edit_frame` (1.8 MB) which is fetched anyway
        // when a board is opened. On a phone that is 24 MB of download *and* 24
        // MB of Cache Storage before the user has done anything, which is a
        // large part of why the first load hurt.
        //
        // What stays: the entry chunk (`index-*.js`, which is the app), its
        // CSS, the icons, and the shell. That is everything needed to paint the
        // launcher with the network down, which is what `navigateFallback`
        // promises. Everything else is cache-first at the moment it is used
        // (the runtimeCaching entries below), so the second visit to any editor
        // is still instant and the first is not a 24 MB download.
        globIgnores: [
          // Workers: each carries a copy of part of the engine and is only
          // wanted when its feature is used.
          'assets/drc_worker-*.js',
          'assets/render_worker-*.js',
          'assets/preload_worker-*.js',
          'assets/board_3d_layers_job-*.js',
          'assets/occt_worker-*.js',
          'assets/occt-*.wasm',
          // Editor chunks: fetched by the route that needs them. Precaching
          // them buys a faster second open at the cost of a slower first load
          // for everyone who never opens that editor.
          'assets/pcb_edit_frame-*.js',
          'assets/pcb_edit_frame_ui-*.js',
          'assets/eeschema_app-*.js',
          'assets/project_sym_lib_table-*.js',
          'assets/board-*.js',
          'assets/pcb3d-*.js',
          'assets/sch_*.js',
          // The 1.2 MB bitmap-font atlas is only drawn on a board canvas.
          'assets/bitmap_font_img-*.png',
          // Image codecs, for the same reason.
          'assets/imag*_wasm-*.js',
        ],
        // index.js alone is 1.7 MB; workbox's default 2 MiB cap would otherwise
        // quietly skip the one file that matters most.
        maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
        // Every app route (/p/<uid>/pcb, /demo/<id>) is index.html, as
        // vercel.json's rewrite already says. Serving it from the precache is
        // what makes a cold-start with no network still paint the launcher.
        navigateFallback: 'index.html',
        // ...except the server functions, which vercel.json's rewrite leaves out too. GitHub's
        // sign-in window lands on /api/github/callback as a NAVIGATION; answered from the
        // precache, it would be the app and not the page that hands the tokens back.
        navigateFallbackDenylist: [/^\/api\//],
        runtimeCaching: [
          {
            // WASM kernels are hashed like every other asset, so cache-first is
            // exact; they are just too big to insist on before first paint.
            urlPattern: ({ url }) =>
              url.pathname.startsWith('/assets/') && url.pathname.endsWith('.wasm'),
            handler: 'CacheFirst',
            options: { cacheName: 'wasm', expiration: { maxEntries: 8 } },
          },
          {
            // The interface catalogs (translation/<lang>.json): 44 files of about
            // 1 MB, of which a user needs one. Never precached - the glob above
            // takes no .json - and cached the first time a language is used, so
            // that language still paints with the network down. Hashed, so
            // cache-first is exact.
            urlPattern: ({ url }: { url: URL }) => /\/assets\/[\w-]+\.json$/.test(url.pathname),
            handler: 'CacheFirst',
            options: { cacheName: 'translation', expiration: { maxEntries: 4 } },
          },
          {
            // The DRC worker, kept out of the precache above. Hashed like
            // every other asset, so cache-first is exact, and a second DRC -
            // or a DRC offline - has it in hand.
            urlPattern: ({ url }: { url: URL }) =>
              /\/assets\/drc_worker-.*\.js$/.test(url.pathname),
            handler: 'CacheFirst',
            options: { cacheName: 'drc-worker', expiration: { maxEntries: 4 } },
          },
          {
            // The rest of what was taken out of the precache: editor chunks,
            // the other workers, the 3D job and the font atlas. Cache-first
            // because every one is content-hashed, so a cache hit is exact and
            // a new build gets a new name. This is what makes the *second*
            // visit to an editor instant without making the first one a 24 MB
            // download.
            //
            // `maxEntries` is bounded because these are megabytes each: a
            // capped LRU is the difference between a cache and a leak.
            urlPattern: ({ url }: { url: URL }) => {
              if (!url.pathname.startsWith('/assets/')) return false;
              return (
                /\/assets\/(render_worker|preload_worker|board_3d_layers_job|occt_worker)-.*\.js$/.test(
                  url.pathname,
                ) ||
                /\/assets\/(pcb_edit_frame|pcb_edit_frame_ui|eeschema_app|project_sym_lib_table|board|pcb3d|sch_[a-z_]+)-.*\.js$/.test(
                  url.pathname,
                ) ||
                /\/assets\/bitmap_font_img-.*\.png$/.test(url.pathname) ||
                /\/assets\/imag[a-z_]*_wasm-.*\.js$/.test(url.pathname)
              );
            },
            handler: 'CacheFirst',
            options: { cacheName: 'editor-chunks', expiration: { maxEntries: 24 } },
          },
        ],
      },
      // Dev keeps Vite's own module server, where a stale worker would serve
      // yesterday's source; the worker exists in builds only.
      devOptions: { enabled: false },
    }),
    ...(uploadMaps
      ? [
          sentryVitePlugin({
            org: SENTRY_ORG,
            project: SENTRY_PROJECT,
            authToken: SENTRY_AUTH_TOKEN,
            // The Vyzorix EDA project lives in Sentry's EU region. The CLI defaults
            // to the US instance, where the upload appears to succeed and then
            // binds to nothing, so this must be set explicitly.
            url: process.env.SENTRY_URL ?? 'https://de.sentry.io/',
            release: { name: RELEASE },
            // Paths are relative to the Vite root (designer/).
            sourcemaps: { filesToDeleteAfterUpload: ['./dist/**/*.map'] },
            // We do not send our own build telemetry to Sentry either.
            telemetry: false,
          }),
        ]
      : []),
  ],
  server: { port: 5173 },
  // zstd-wasm locates zstd.wasm next to its own module via import.meta.url;
  // pre-bundling would move the JS into .vite/deps without the wasm, so serve
  // the package as-is (production builds handle new URL(..., import.meta.url)
  // natively and copy the asset).
  optimizeDeps: { exclude: ['@bokuweb/zstd-wasm'] },
});
