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
  engineProc = spawn(
    'node',
    [join(REPO, 'server/engine/main.mjs'), '--port', String(ENGINE_PORT)],
    {
      cwd: REPO,
      stdio: 'ignore',
    },
  );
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
    await client.callTool({
      name: 'open_document',
      arguments: { fileName: 'cm5.kicad_pcb', text },
    });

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

  it('exposes the solved capabilities, not just the applied ones', async () => {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);

    // These four are the engine solving something -- routing a path, resolving a
    // reference, building an outline, pouring copper -- rather than the client
    // naming an operation it already worked out.
    for (const n of ['place_footprints', 'route', 'add_zone', 'fill_zones']) {
      expect(names, `${n} is missing`).toContain(n);
    }
  });

  it('places a footprint by reference and reports a bad one honestly', async () => {
    const board = readFileSync(BOARD, 'utf8');
    await client.callTool({
      name: 'open_document',
      arguments: { fileName: 'cm5.kicad_pcb', text: board },
    });

    const ok = JSON.parse(
      resultText(
        await client.callTool({
          name: 'place_footprints',
          arguments: { placements: [{ ref: 'C101', x: 105_000_000, y: 95_000_000, rotation: 90 }] },
        }),
      ),
    );
    expect(ok.applied).toBe(1);
    expect(ok.errors).toEqual([]);

    // A reference that is not on the board is an error the caller can read, and
    // the good placements in the same call are not lost with it.
    const mixed = JSON.parse(
      resultText(
        await client.callTool({
          name: 'place_footprints',
          arguments: {
            placements: [
              { ref: 'C101', x: 1_000_000, y: 1_000_000 },
              { ref: 'NOPE9', x: 0, y: 0 },
            ],
          },
        }),
      ),
    );
    expect(mixed.applied).toBe(1);
    expect(mixed.errors.join(' ')).toContain('NOPE9');
  }, 120_000);

  it('routes copper, and says why when it cannot', async () => {
    const board = readFileSync(BOARD, 'utf8');
    await client.callTool({
      name: 'open_document',
      arguments: { fileName: 'cm5.kicad_pcb', text: board },
    });

    const r = await client.callTool({
      name: 'route',
      arguments: {
        fromX: 100_000_000,
        fromY: 100_000_000,
        toX: 110_000_000,
        toY: 100_000_000,
        layer: 'F.Cu',
      },
    });
    // Either it routes or it explains; both are answers. What must not happen is
    // silence.
    expect(resultText(r).length).toBeGreaterThan(10);
  }, 120_000);

  it('adds a zone and pours copper into it', async () => {
    const board = readFileSync(BOARD, 'utf8');
    await client.callTool({
      name: 'open_document',
      arguments: { fileName: 'cm5.kicad_pcb', text: board },
    });

    const zone = await client.callTool({
      name: 'add_zone',
      arguments: {
        net: 1,
        netName: 'GND',
        layer: 'F.Cu',
        outline: [
          { x: 90_000_000, y: 90_000_000 },
          { x: 120_000_000, y: 90_000_000 },
          { x: 120_000_000, y: 120_000_000 },
          { x: 90_000_000, y: 120_000_000 },
        ],
        minThickness: 250_000,
      },
    });
    expect(zone.isError).not.toBe(true);

    const fill = await client.callTool({ name: 'fill_zones', arguments: {} });
    expect(fill.isError).not.toBe(true);
    expect(resultText(fill)).toMatch(/filled \d+ zone/);
  }, 180_000);

  it('opens a schematic, runs ERC and saves it back', async () => {
    const SCH = '/workspace/repos/kicad/demos/ecc83/ecc83-pp.kicad_sch';
    const text = readFileSync(SCH, 'utf8');

    const opened = JSON.parse(
      resultText(
        await client.callTool({
          name: 'open_schematic',
          arguments: { fileName: 'ecc83-pp.kicad_sch', text },
        }),
      ),
    );
    // A real hierarchy: two sheets, and the symbols the file actually has.
    expect(opened.summary.sheetCount).toBe(2);
    expect(opened.summary.symbolCount).toBeGreaterThan(50);

    const erc = resultText(await client.callTool({ name: 'run_erc', arguments: {} }));
    // ERC either finds something or says it is clean; both are answers, and a
    // silent empty string would be neither.
    expect(erc.length).toBeGreaterThan(5);

    const saved = resultText(await client.callTool({ name: 'save_schematic', arguments: {} }));
    // The save must be the schematic, not an empty root: the bug this caught was
    // saving `Root()`, the virtual sheet above the hierarchy, which writes a bare
    // `(kicad_sch)` with no symbols at all.
    expect(saved).toContain('(kicad_sch');
    expect(saved).toContain('lib_symbols');
    expect((saved.match(/\(symbol /g) ?? []).length).toBeGreaterThan(1);
  }, 180_000);

  it('exports a fabrication set from a board', async () => {
    const board = readFileSync(BOARD, 'utf8');
    await client.callTool({
      name: 'open_document',
      arguments: { fileName: 'cm5.kicad_pcb', text: board },
    });

    const out = JSON.parse(
      resultText(await client.callTool({ name: 'export_board', arguments: {} })),
    );
    expect(out.count).toBeGreaterThan(10);

    const names: string[] = out.files.map((f: { name: string }) => f.name);
    // Copper on every layer, and the outline — the files a fabricator asks for.
    expect(names.some((n) => /F_Cu\.gbr$/.test(n))).toBe(true);
    expect(names.some((n) => /Edge_Cuts\.gbr$/.test(n))).toBe(true);
    expect(names.some((n) => /\.drl$/.test(n))).toBe(true);

    // Bytes, not placeholders: a Gerber opens with a format command.
    const first = out.files.find((f: { name: string }) => f.name.endsWith('.gbr'));
    const decoded = Buffer.from(first.bytes, 'base64').toString('utf8');
    expect(decoded.length).toBeGreaterThan(100);
    expect(decoded).toMatch(/^%|^G04|^M48/);
  }, 180_000);

  it('exports the board as a STEP solid', async () => {
    const board = readFileSync(BOARD, 'utf8');
    await client.callTool({
      name: 'open_document',
      arguments: { fileName: 'cm5.kicad_pcb', text: board },
    });

    const r = await client.callTool({ name: 'export_board', arguments: { step: true } });

    // A large board's STEP can exceed the reply ceiling, which is a legitimate
    // refusal and not a failure of the writer. Either outcome is checked below.
    if (r.isError) {
      expect(resultText(r)).toMatch(/too large/i);
      return;
    }

    // The tool returns the fabrication set as well as the STEP file, so the
    // assertion is on the STEP member rather than on the count: a caller that
    // names one format still gets the board's other outputs alongside it.
    const out = JSON.parse(resultText(r));
    const file = out.files.find((f: { name: string }) => f.name.endsWith('.step'));
    expect(file, 'no .step file in the reply').toBeDefined();

    // The bytes must be a real STEP document, not a placeholder: an AP214 file
    // opens with the ISO-10303-21 magic and describes at least one solid.
    const step = Buffer.from(file.bytes, 'base64').toString('utf8');
    expect(step.startsWith('ISO-10303-21;')).toBe(true);
    expect(step).toContain('AUTOMOTIVE_DESIGN');
    expect(step).toContain('MANIFOLD_SOLID_BREP');
    expect(step.trimEnd().endsWith('END-ISO-10303-21;')).toBe(true);
  }, 300_000);

  it('exports the schematic as SVG, PDF, netlist and BOM', async () => {
    const SCH = '/workspace/repos/kicad/demos/ecc83/ecc83-pp.kicad_sch';
    await client.callTool({
      name: 'open_schematic',
      arguments: { fileName: 'ecc83-pp.kicad_sch', text: readFileSync(SCH, 'utf8') },
    });

    const r = await client.callTool({ name: 'export_schematic', arguments: {} });
    expect(r.isError).toBeFalsy();

    const body = resultText(r);
    const { files } = JSON.parse(body.slice(body.indexOf('{'))) as {
      files: { name: string; bytes: string }[];
    };

    const byExt = (ext: string) =>
      files.filter((f) => f.name.endsWith(ext)).map((f) => Buffer.from(f.bytes, 'base64'));

    // All four formats in one call, and each must be the real thing rather than
    // an empty file with the right extension.
    const svg = byExt('.svg');
    const pdf = byExt('.pdf');
    const net = byExt('.net');
    const csv = byExt('.csv');

    expect(svg.length).toBeGreaterThan(0);
    expect(svg[0]!.toString('utf8')).toContain('<svg');

    expect(pdf.length).toBe(1);
    expect(pdf[0]!.toString('latin1').slice(0, 8)).toBe('%PDF-1.5');

    expect(net.length).toBe(1);
    expect(net[0]!.toString('utf8').startsWith('(export')).toBe(true);

    expect(csv.length).toBe(1);
    // The header is the CLI's, which is what makes the file openable by the
    // scripts a fabricator already has.
    expect(csv[0]!.toString('utf8').split('\n')[0]).toBe('"Refs","Value","Footprint","Qty","DNP"');
  }, 180_000);

  it('narrows the schematic export to the formats asked for', async () => {
    const SCH = '/workspace/repos/kicad/demos/ecc83/ecc83-pp.kicad_sch';
    await client.callTool({
      name: 'open_schematic',
      arguments: { fileName: 'ecc83-pp.kicad_sch', text: readFileSync(SCH, 'utf8') },
    });

    const r = await client.callTool({ name: 'export_schematic', arguments: { bom: true } });
    const body = resultText(r);
    const { files } = JSON.parse(body.slice(body.indexOf('{'))) as { files: { name: string }[] };

    // Naming one format must not pay for the other three: a plot of a big
    // schematic is the expensive one, and a caller asking for a BOM should not
    // wait for it.
    expect(files.map((f) => f.name)).toEqual(['ecc83-pp.csv']);
  }, 180_000);

  it('edits a schematic, undoes and redoes it', async () => {
    const SCH = '/workspace/repos/kicad/demos/ecc83/ecc83-pp.kicad_sch';
    await client.callTool({
      name: 'open_schematic',
      arguments: { fileName: 'ecc83-pp.kicad_sch', text: readFileSync(SCH, 'utf8') },
    });

    const edit = resultText(
      await client.callTool({
        name: 'edit_schematic',
        arguments: { zsch: 'note "mcp edit" @40,40' },
      }),
    );
    expect(edit).toContain('applied 1');

    const saved = resultText(await client.callTool({ name: 'save_schematic', arguments: {} }));
    expect(saved).toContain('mcp edit');

    // Undo is document-level: it must actually remove the note, not just report
    // that it did.
    expect(resultText(await client.callTool({ name: 'undo_schematic', arguments: {} }))).toContain(
      'undone',
    );
    expect(
      resultText(await client.callTool({ name: 'save_schematic', arguments: {} })),
    ).not.toContain('mcp edit');

    expect(resultText(await client.callTool({ name: 'redo_schematic', arguments: {} }))).toContain(
      'redone',
    );
    expect(resultText(await client.callTool({ name: 'save_schematic', arguments: {} }))).toContain(
      'mcp edit',
    );
  }, 180_000);

  it('reports a bad zsch line without applying the rest', async () => {
    const SCH = '/workspace/repos/kicad/demos/ecc83/ecc83-pp.kicad_sch';
    await client.callTool({
      name: 'open_schematic',
      arguments: { fileName: 'ecc83-pp.kicad_sch', text: readFileSync(SCH, 'utf8') },
    });

    const r = await client.callTool({
      name: 'edit_schematic',
      arguments: { zsch: 'note "good" @10,10\nsym U9 Nope:Thing @10,10' },
    });
    const body = resultText(r);
    // A bad symbol is named, and the batch is refused rather than half-applied:
    // a partial schematic is worse than a refused edit.
    expect(body).toContain('Nope:Thing');
    expect(
      resultText(await client.callTool({ name: 'save_schematic', arguments: {} })),
    ).not.toContain('"good"');
  }, 180_000);

  it('refuses an export too large for one reply instead of dropping the connection', async () => {
    const board = readFileSync(BOARD, 'utf8');
    await client.callTool({
      name: 'open_document',
      arguments: { fileName: 'cm5.kicad_pcb', text: board },
    });

    // A board's VRML is ~16 MB of base64, which closes a stdio MCP connection
    // outright. The tool must say so; a dead server reports nothing at all.
    const r = await client.callTool({ name: 'export_board', arguments: { vrml: true } });
    expect(r.isError).toBe(true);
    expect(resultText(r)).toMatch(/too large/i);

    // ...and the connection still works after it.
    const gerbers = JSON.parse(
      resultText(await client.callTool({ name: 'export_board', arguments: { gerbers: true } })),
    );
    expect(gerbers.count).toBeGreaterThan(10);
  }, 240_000);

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
    await client.callTool({
      name: 'open_document',
      arguments: { fileName: 'cm5.kicad_pcb', text },
    });

    const listed = JSON.parse(
      resultText(await client.callTool({ name: 'list_documents', arguments: {} })),
    );
    expect(listed.length).toBeGreaterThan(0);

    const closed = resultText(await client.callTool({ name: 'close_document', arguments: {} }));
    expect(closed).toContain('closed');

    const after = JSON.parse(
      resultText(await client.callTool({ name: 'list_documents', arguments: {} })),
    );
    expect(after.length).toBe(listed.length - 1);
  }, 120_000);
});
