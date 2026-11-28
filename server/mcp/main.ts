// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
/**
 * `vyzorix-mcp`: the engine, spoken as MCP over stdio.
 *
 * ### Why stdio
 *
 * The MCP stdio transport is what a host launches: Claude Code, Cursor, VS
 * Code, a test harness. No port, no OAuth, no CORS -- the host starts this
 * process and talks to it on its own pipes. The engine it fronts is a separate
 * process with its own HTTP surface, so the two concerns stay apart: this is a
 * protocol adapter, not a service.
 *
 *     node server/mcp/main.mjs --engine http://127.0.0.1:7718
 *
 * ### What it does not do
 *
 * It does not start the engine. The supervisor owns processes; a tool adapter
 * that spawned things would be a second supervisor, and the failure modes would
 * be the host's problem instead of ours. If the engine is not there, every tool
 * says so and the message names the address it tried.
 *
 * ### Registering the tools
 *
 * One loop over the table in `tools.ts`. Adding a tool is one entry there; this
 * file never changes.
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { ZodRawShape } from 'zod';
import { Engine } from './engine.js';
import { tools } from './tools.js';

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
}

const engineUrl = arg('engine', process.env.VYZORIX_ENGINE_URL ?? 'http://127.0.0.1:7718');

export function buildServer(engine: Engine): McpServer {
  const server = new McpServer({
    name: 'vyzorix-eda',
    version: '0.1.0',
  });

  for (const tool of tools(engine)) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.inputSchema as ZodRawShape,
      },
      async (args: Record<string, unknown>) => {
        try {
          return await tool.handler(args as never);
        } catch (e) {
          // A failing tool is a tool result, not a protocol error: the host
          // shows it to the model, and the model can act on it. Throwing here
          // would abort the call and lose the message.
          const msg = e instanceof Error ? e.message : String(e);
          return {
            content: [
              {
                type: 'text' as const,
                text: `${tool.name}: ${msg}\n(the engine is at ${engine.url})`,
              },
            ],
            isError: true,
          };
        }
      },
    );
  }

  return server;
}

async function main(): Promise<void> {
  const engine = new Engine(engineUrl);
  const server = buildServer(engine);

  // stdout is the MCP channel; anything we print would corrupt the protocol.
  // So a startup line goes to stderr, which hosts show as logs.
  console.error(`vyzorix-mcp: engine at ${engineUrl}`);

  await server.connect(new StdioServerTransport());
}

// Start unless a test imported this module.
//
// Not keyed on the script name: bundled, this code lives in `bundle.mjs` and is
// reached through a thin entry. `VYZORIX_MCP_NO_START` is the explicit opt-out a
// test sets before importing, which is one line and cannot be fooled by a rename.
if (process.env.VYZORIX_MCP_NO_START !== '1') {
  main().catch((e: unknown) => {
    console.error(`vyzorix-mcp: fatal: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  });
}
