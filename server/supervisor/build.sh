#!/bin/sh
# Transpile the supervisor's TypeScript to the .mjs Node runs.
#
# These files are TypeScript because the rest of the repo is, and they are
# bundled rather than type-checked by tsc because they are plain scripts with no
# imports outside node: -- esbuild's TS loader is the whole toolchain they need.
set -e
cd "$(dirname "$0")/../.."
for f in supervisor build proxy main; do
  ./node_modules/.bin/esbuild "server/supervisor/$f.ts" --format=esm --target=node22 \
    --outfile="server/supervisor/$f.mjs" --legal-comments=none
done
echo "supervisor: built"
