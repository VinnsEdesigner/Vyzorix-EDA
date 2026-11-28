// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
/**
 * The tools, as a model reads them.
 *
 * Descriptions are written for the caller, not for us: they say what the tool
 * does, what it needs, and what comes back, because that is the whole interface
 * a model has. Every one maps to an engine RPC -- see `engine.ts` for why there
 * is nothing of its own here.
 *
 * ### Naming
 *
 * `verb_noun`, grouped by what a designer is doing: `open_document`,
 * `read_board`, `place`/`route`, `run_drc`, `undo`. A model that knows what it
 * wants ("route this net") should find the tool by name without reading the
 * list.
 *
 * ### What is deliberately not a tool
 *
 * Nothing that would need a UI: no "click", no "select in the panel". The
 * engine has no window, and a tool that pretended otherwise would be a promise
 * it could not keep.
 */

import { z } from 'zod';
import { DocumentKind } from '@vyzorix/designer/src/gen/vyzorix/engine/v1/engine_pb.js';
import type { Engine } from './engine.js';

/** A tool result, in the shape an MCP host expects. */
export interface ToolResult {
  content: { type: 'text'; text: string }[];
  isError?: boolean;
}

const text = (t: string): ToolResult => ({ content: [{ type: 'text', text: t }] });
const fail = (t: string): ToolResult => ({ content: [{ type: 'text', text: t }], isError: true });

/** The common "which document" argument. */
const sessionArg = z
  .string()
  .optional()
  .describe('Session id from open_document. Omit to mean the most recently opened document.');

/** Big integers cross Connect's JSON as strings; the engine wants them so. */
const iu = (n: number): bigint => BigInt(Math.round(n));

/**
 * One tool: its schema and what it does.
 *
 * The registration in `server.ts` is mechanical over this table, so adding a
 * tool is one entry and no plumbing.
 */
export interface ToolDef<Shape extends z.ZodRawShape = z.ZodRawShape> {
  name: string;
  title: string;
  description: string;
  inputSchema: Shape;
  handler: (args: z.infer<z.ZodObject<Shape>>) => Promise<ToolResult>;
}

export function tools(engine: Engine): ToolDef[] {
  const all: ToolDef[] = [
    // ---------------------------------------------------------------------
    // Documents
    // ---------------------------------------------------------------------
    {
      name: 'open_document',
      title: 'Open a document',
      description:
        'Open a KiCad PCB document from its text and start a session. Returns a session id and a summary ' +
        '(footprint, track and zone counts, net count, copper layers). Every other tool takes that id, or ' +
        'defaults to the most recently opened document. Re-opening identical text reuses the engine\'s ' +
        'cached session and costs no upload.',
      inputSchema: {
        fileName: z.string().describe('The file name, e.g. "board.kicad_pcb".'),
        text: z.string().describe('The document\'s full text, as it is on disk.'),
        kind: z
          .enum(['pcb', 'schematic'])
          .optional()
          .describe('Document kind. Only "pcb" is implemented on the engine today.'),
      },
      handler: async ({ fileName, text: docText, kind }) => {
        const doc = await engine.open(
          fileName,
          docText,
          kind === 'schematic' ? DocumentKind.SCHEMATIC : DocumentKind.PCB,
        );
        return text(
          JSON.stringify({ session: doc.session, fileName: doc.fileName, summary: doc.summary }, null, 2),
        );
      },
    },
    {
      name: 'list_documents',
      title: 'List open documents',
      description: 'The documents this server currently has open, with their session ids. The current one is marked.',
      inputSchema: {},
      handler: async () => text(JSON.stringify(engine.list(), null, 2)),
    },
    {
      name: 'close_document',
      title: 'Close a document',
      description: 'Close a session and free the engine\'s copy of the board. Do this when finished.',
      inputSchema: { session: sessionArg },
      handler: async ({ session }) => text(`closed ${await engine.close(session)}`),
    },

    // ---------------------------------------------------------------------
    // Reading
    // ---------------------------------------------------------------------
    {
      name: 'read_document',
      title: 'Read the whole document',
      description:
        'The document as KiCad s-expression text, after the engine\'s normalisation. This is what a save ' +
        'would write. Large for a real board -- prefer read_region when you only need part of it.',
      inputSchema: { session: sessionArg },
      handler: async ({ session }) => {
        const doc = engine.resolve(session);
        const r = await engine.client.getDocument({ session: doc.session });
        return text(r.text);
      },
    },
    {
      name: 'read_skeleton',
      title: 'Read the board skeleton',
      description:
        'The board\'s preamble with no items: layers and their names, the stackup, design settings, the net ' +
        'table, the paper size. A few kilobytes, against megabytes for the whole board. Use it to learn the ' +
        'board\'s structure cheaply.',
      inputSchema: { session: sessionArg },
      handler: async ({ session }) => {
        const doc = engine.resolve(session);
        return text((await engine.client.getSkeleton({ session: doc.session })).text);
      },
    },
    {
      name: 'read_region',
      title: 'Read the items in a region',
      description:
        'The board items inside a rectangle, as s-expression text. The cheap way to read a large board: ' +
        'named one screenful at a time, it returns tens of items instead of thousands. Coordinates are ' +
        'KiCad internal units (nanometres); a 40 mm window is 40000000 wide.',
      inputSchema: {
        session: sessionArg,
        x: z.number().describe('Left edge, internal units.'),
        y: z.number().describe('Top edge, internal units.'),
        width: z.number().describe('Region width, internal units.'),
        height: z.number().describe('Region height, internal units.'),
        types: z
          .array(z.string())
          .optional()
          .describe('Restrict to these item classes, e.g. ["FOOTPRINT"]. Empty means all.'),
        omitZoneFill: z
          .boolean()
          .optional()
          .describe('Leave out zone fill polygons (default true). They are most of a board\'s bytes.'),
      },
      handler: async ({ session, x, y, width, height, types, omitZoneFill }) => {
        const doc = engine.resolve(session);
        const r = await engine.client.getRegion({
          session: doc.session,
          region: { origin: { x: iu(x), y: iu(y) }, size: { x: iu(width), y: iu(height) } },
          intersecting: true,
          types: types ?? [],
          omitZoneFill: omitZoneFill ?? true,
        });
        const body = r.items.map((i) => i.text).join('\n');
        const head = `${r.items.length} item(s)${r.truncated ? ', truncated' : ''}`;
        return text(`${head}\n${body}`);
      },
    },
    {
      name: 'read_ratsnest',
      title: 'Read the ratsnest',
      description:
        'The unconnected pairs in a region: lines with both ends on screen. A ratsnest is whole-board ' +
        'information, so it is computed on the engine rather than derived by you. An empty list means the ' +
        'board is fully routed.',
      inputSchema: {
        session: sessionArg,
        x: z.number().describe('Left edge, internal units.'),
        y: z.number().describe('Top edge, internal units.'),
        width: z.number().describe('Region width, internal units.'),
        height: z.number().describe('Region height, internal units.'),
      },
      handler: async ({ session, x, y, width, height }) => {
        const doc = engine.resolve(session);
        const r = await engine.client.getRatsnest({
          session: doc.session,
          region: { origin: { x: iu(x), y: iu(y) }, size: { x: iu(width), y: iu(height) } },
        });
        const lines = r.lines.map(
          (l) => `net ${l.netCode}: (${l.start?.x},${l.start?.y}) -> (${l.end?.x},${l.end?.y})`,
        );
        return text(lines.length ? `${lines.length} unconnected pair(s)\n${lines.join('\n')}` : 'fully routed');
      },
    },

    // ---------------------------------------------------------------------
    // Editing
    // ---------------------------------------------------------------------
    {
      name: 'add_track',
      title: 'Add a track',
      description:
        'Add one copper track segment on a layer. Coordinates are internal units (nanometres); width too. ' +
        'A 0.25 mm track on the top layer is width 250000, layer 0.',
      inputSchema: {
        session: sessionArg,
        startX: z.number(),
        startY: z.number(),
        endX: z.number(),
        endY: z.number(),
        width: z.number().describe('Track width, internal units.'),
        layer: z.number().describe('Layer id: 0 is F.Cu, 31 is B.Cu.'),
        net: z.number().optional().describe('Net code, or 0 for unconnected.'),
      },
      handler: async (a) => {
        const doc = engine.resolve(a.session);
        const r = await engine.client.applyEdits({
          session: doc.session,
          label: 'add track',
          baseVersion: 0n,
          operations: [
            {
              op: {
                case: 'addTrack',
                value: {
                  start: { x: iu(a.startX), y: iu(a.startY) },
                  end: { x: iu(a.endX), y: iu(a.endY) },
                  width: iu(a.width),
                  layer: a.layer,
                  net: a.net ?? 0,
                },
              },
            },
          ],
        });
        return text(JSON.stringify({ version: String(r.version), added: r.upserted.length }, null, 2));
      },
    },
    {
      name: 'add_via',
      title: 'Add a via',
      description: 'Add a through via between two layers. Diameter and drill are internal units (nanometres).',
      inputSchema: {
        session: sessionArg,
        x: z.number(),
        y: z.number(),
        diameter: z.number().describe('Pad diameter, internal units.'),
        drill: z.number().describe('Drill diameter, internal units.'),
        fromLayer: z.number().describe('Outer layer id, e.g. 0 for F.Cu.'),
        toLayer: z.number().describe('Other layer id, e.g. 31 for B.Cu.'),
        net: z.number().optional(),
      },
      handler: async (a) => {
        const doc = engine.resolve(a.session);
        const r = await engine.client.applyEdits({
          session: doc.session,
          label: 'add via',
          baseVersion: 0n,
          operations: [
            {
              op: {
                case: 'addVia',
                value: {
                  at: { x: iu(a.x), y: iu(a.y) },
                  diameter: iu(a.diameter),
                  drill: iu(a.drill),
                  fromLayer: a.fromLayer,
                  toLayer: a.toLayer,
                  net: a.net ?? 0,
                },
              },
            },
          ],
        });
        return text(JSON.stringify({ version: String(r.version), added: r.upserted.length }, null, 2));
      },
    },
    {
      name: 'move_items',
      title: 'Move items',
      description:
        'Move items by a delta, by their KiCad UUIDs. Ids come from read_region or read_document. ' +
        'The delta is internal units.',
      inputSchema: {
        session: sessionArg,
        ids: z.array(z.string()).describe('Item UUIDs.'),
        dx: z.number().describe('Delta X, internal units.'),
        dy: z.number().describe('Delta Y, internal units.'),
      },
      handler: async (a) => {
        const doc = engine.resolve(a.session);
        const r = await engine.client.applyEdits({
          session: doc.session,
          label: 'move',
          baseVersion: 0n,
          operations: [
            {
              op: {
                case: 'move',
                value: {
                  items: a.ids.map((value) => ({ value })),
                  delta: { x: iu(a.dx), y: iu(a.dy) },
                },
              },
            },
          ],
        });
        return text(JSON.stringify({ version: String(r.version), moved: r.upserted.length, notices: r.notices }, null, 2));
      },
    },
    {
      name: 'delete_items',
      title: 'Delete items',
      description:
        'Delete items by their KiCad UUIDs. Ids come from read_region or read_document. The deletion is one ' +
        'undo step, so `undo` puts every item back.',
      inputSchema: { session: sessionArg, ids: z.array(z.string()) },
      handler: async (a) => {
        const doc = engine.resolve(a.session);
        const r = await engine.client.applyEdits({
          session: doc.session,
          label: 'delete',
          baseVersion: 0n,
          operations: [{ op: { case: 'delete', value: { items: a.ids.map((value) => ({ value })) } } }],
        });
        return text(JSON.stringify({ version: String(r.version), removed: r.removed.length }, null, 2));
      },
    },
    {
      name: 'undo',
      title: 'Undo the last edit',
      description:
        'Undo one edit on the engine\'s own undo stack. Each tool call is one undo step, so this reverses ' +
        'the last add_track, add_via, move_items or delete_items.',
      inputSchema: { session: sessionArg },
      handler: async ({ session }) => {
        const doc = engine.resolve(session);
        const r = await engine.client.undo({ session: doc.session });
        return text(r.applied ? 'undone' : 'nothing to undo');
      },
    },
    {
      name: 'redo',
      title: 'Redo',
      description:
        'Redo the most recently undone edit. Says so plainly when there is nothing to redo, rather than ' +
        'failing: an empty undo stack is a state, not an error.',
      inputSchema: { session: sessionArg },
      handler: async ({ session }) => {
        const doc = engine.resolve(session);
        const r = await engine.client.redo({ session: doc.session });
        return text(r.applied ? 'redone' : 'nothing to redo');
      },
    },
    {
      name: 'save_document',
      title: 'Save the document',
      description:
        'Write the document back out as KiCad s-expression text, exactly as a save would. This is how you get ' +
        'the result out, after editing.',
      inputSchema: { session: sessionArg },
      handler: async ({ session }) => {
        const doc = engine.resolve(session);
        const r = await engine.client.saveDocument({ session: doc.session });
        return text(r.text);
      },
    },

    // ---------------------------------------------------------------------
    // Checking
    // ---------------------------------------------------------------------
    {
      name: 'run_drc',
      title: 'Run a design rule check',
      description:
        'Run DRC on the board and return every violation. Slow on a large board (tens of seconds), so it is ' +
        'started and then polled; this tool waits for the result. Findings name the rule, the message and the ' +
        'items involved.',
      inputSchema: { session: sessionArg },
      handler: async ({ session }) => {
        const doc = engine.resolve(session);
        const started = await engine.client.startDrc({ session: doc.session });

        for (;;) {
          const st = await engine.client.getDrcStatus({ job: started.job });
          if (st.state !== 1 /* RUNNING */) {
            if (st.state !== 2 /* DONE */) return fail(st.error || 'DRC failed');
            break;
          }
          await new Promise((r) => setTimeout(r, 500));
        }

        const r = await engine.client.getDrcResult({ job: started.job });
        if (r.diagnostics.length === 0) return text('DRC clean');

        const lines = r.diagnostics.map(
          (d) => `[${d.severity}] ${d.message}${d.rule ? ` (${d.rule})` : ''} @(${d.position?.x},${d.position?.y})`,
        );
        return text(`${r.diagnostics.length} violation(s)\n${lines.join('\n')}`);
      },
    },
  ];

  return all;
}
