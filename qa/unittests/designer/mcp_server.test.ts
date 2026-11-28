// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
/**
 * The MCP server, driven the way a host drives it.
 *
 * Not a unit test of the handlers -- those would pass against an engine that was
 * not there. This spawns the bundled server as a subprocess and speaks the real
 * protocol to it: initialize, tools/list, tools/call. If the wiring, the
 * schemas or the error handling were wrong, nothing here would come back.
 *
 * The engine has to be running. A tool call that reaches it and returns a board
 * is the whole point; a test against a mock would prove only that the mock
 * agrees with itself.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const REPO = fileURLToPath(new URL('../../../', import.meta.url));
const ENGINE_PORT = 7801;
const BOARD = '/workspace/repos/kicad/demos/cm5_minima/CM5_MINIMA_3.kicad_pcb';

let engineProc: ChildProcess;
let client: Client;

/** Text of a tool result. */
const resultText = (r: unknown): string => {
  const content = (r as { content?: { type: string; text?: string }[] }).content ?? [];
  return content.map((c) => c.text ?? '').join('\n');
};

beforeAll(async () => {
  // The engine, as its own process -- the MCP server does not start it.
  engineProc = spawn('node', [join(REPO, 'server/engine/main.mjs'), '--port', String(ENGINE_PORT)], {
    cwd: REPO,
    stdio: 'ignore',
  });
  for (let i = 0; i < 80; i++) {
    try {
      await fetch(`http://127.0.0.1:${ENGINE_PORT}/`, { method: 'POST', body: '{}' });
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 250));
    }
  }

  // The MCP server, launched over stdio exactly as a host launches it.
  const transport = new StdioClientTransport({
    command: 'node',
    args: [join(REPO, 'server/mcp/bundle.mjs'), '--engine', `http://127.0.0.1:${ENGINE_PORT}`],
    cwd: REPO,
    stderr: 'pipe',
  });

  client = new Client({ name: 'vyzorix-mcp-test', version: '0.0.0' }, { capabilities: {} });
  await client.connect(transport);
}, 60_000);

afterAll(async () => {
  await client?.close().catch(() => {});
  engineProc?.kill();
});

describe('vyzorix-mcp handshake', () => {
  it('lists the tools a model would see, with descriptions and schemas', async () => {
    const { tools } = await client.listTools();

    const names = tools.map((t) => t.name);
    expect(names).toContain('open_document');
    expect(names).toContain('read_region');
    expect(names).toContain('run_drc');
    expect(names).toContain('save_document');

    // A tool a model cannot understand is a tool it cannot use.
    for (const t of tools) {
      expect(t.description, `${t.name} has no description`).toBeTruthy();
      expect(t.description!.length, `${t.name}'s description is too thin`).toBeGreaterThan(40);
      expect(t.inputSchema, `${t.name} has no schema`).toBeTruthy();
    }
  });

  it('reads the board summary from the engine', async () => {
    const text = readFileSync(BOARD, 'utf8');
    const r = await client.callTool({
      name: 'open_document',
      arguments: { fileName: 'cm5.kicad_pcb', text },
    });

    const body = resultText(r);
    const parsed = JSON.parse(body) as { session: string; summary: { footprintCount: number } };
    expect(parsed.session).toBeTruthy();
    // The real board's footprint count, from the engine -- not a mock's idea of it.
    expect(parsed.summary.footprintCount).toBe(112);
  }, 120_000);

  it('reads a region and returns item text', async () => {
    const text = readFileSync(BOARD, 'utf8');
    await client.callTool({ name: 'open_document', arguments: { fileName: 'cm5.kicad_pcb', text } });

    const r = await client.callTool({
      name: 'read_region',
      arguments: { x: -1e9, y: -1e9, width: 2e9, height: 2e9, types: ['PCB_TRACK'] },
    });

    const body = resultText(r);
    expect(body).toMatch(/\d+ item/);
    expect(body).toContain('(segment');
    // A whole-board track query on this board is thousands of items; the point
    // is that real text came back, not that it is small.
    expect(body.length).toBeGreaterThan(1000);
  }, 120_000);

  it('reports a clean callee failure as a tool result, not a protocol error', async () => {
    // No document open in a fresh call would be a state error; instead ask for a
    // session that does not exist, which is the more likely mistake.
    const r = await client.callTool({
      name: 'read_document',
      arguments: { session: 'not-a-real-session' },
    });

    expect(r.isError).toBe(true);
    expect(resultText(r)).toContain('no such open document');
    // ...and it names the engine, so a wrong address is a one-line diagnosis.
    expect(resultText(r)).toContain('127.0.0.1');
  }, 60_000);

  it('lists and closes what it has open', async () => {
    const text = readFileSync(BOARD, 'utf8');
    await client.callTool({ name: 'open_document', arguments: { fileName: 'cm5.kicad_pcb', text } });

    const listed = JSON.parse(resultText(await client.callTool({ name: 'list_documents', arguments: {} })));
    expect(listed.length).toBeGreaterThan(0);

    const closed = resultText(await client.callTool({ name: 'close_document', arguments: {} }));
    expect(closed).toContain('closed');

    const after = JSON.parse(resultText(await client.callTool({ name: 'list_documents', arguments: {} })));
    expect(after.length).toBe(listed.length - 1);
  }, 120_000);
});
