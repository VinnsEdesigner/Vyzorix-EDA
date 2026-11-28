// Builds daemon.mjs's dependencies into one bundle.
//   node daemon/build.mjs
import { build } from 'esbuild';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

await build({
  entryPoints: [resolve(here, 'entry.ts')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  outfile: resolve(here, 'bundle.mjs'),
  external: ['node:*'],
  minify: false,
  legalComments: 'none',
});
console.log('daemon/bundle.mjs written');
