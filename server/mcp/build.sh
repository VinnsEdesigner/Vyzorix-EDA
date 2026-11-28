#!/bin/sh
# Bundle the MCP server: TypeScript in, one .mjs out.
#
# The @modelcontextprotocol/sdk and the generated protobuf code are bundled in,
# so the file runs from anywhere with no install step. node: builtins stay
# external, as everywhere in this repo's server builds.
set -e
cd "$(dirname "$0")/../.."
./node_modules/.bin/esbuild server/mcp/main.ts \
  --bundle --platform=node --format=esm --target=node22 \
  --outfile=server/mcp/bundle.mjs \
  --external:'node:*' \
  --loader:.png=empty --loader:.svg=empty \
  --legal-comments=none
echo "mcp: built server/mcp/bundle.mjs"
