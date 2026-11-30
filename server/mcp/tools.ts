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
        "defaults to the most recently opened document. Re-opening identical text reuses the engine's " +
        'cached session and costs no upload.',
      inputSchema: {
        fileName: z.string().describe('The file name, e.g. "board.kicad_pcb".'),
        text: z.string().describe("The document's full text, as it is on disk."),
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
          JSON.stringify(
            { session: doc.session, fileName: doc.fileName, summary: doc.summary },
            null,
            2,
          ),
        );
      },
    },
    {
      name: 'list_documents',
      title: 'List open documents',
      description:
        'The documents this server currently has open, with their session ids. The current one is marked.',
      inputSchema: {},
      handler: async () => text(JSON.stringify(engine.list(), null, 2)),
    },
    {
      name: 'close_document',
      title: 'Close a document',
      description:
        "Close a session and free the engine's copy of the board. Do this when finished.",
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
        "The document as KiCad s-expression text, after the engine's normalisation. This is what a save " +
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
        "The board's preamble with no items: layers and their names, the stackup, design settings, the paper " +
        'size, and every net with the code an edit needs and the pad count that says whether it is a rail or ' +
        'a signal. A few kilobytes, against megabytes for the whole board.',
      inputSchema: { session: sessionArg },
      handler: async ({ session }) => {
        const doc = engine.resolve(session);
        const sk = await engine.client.getSkeleton({ session: doc.session });
        const nets = (sk.nets ?? [])
          .map((n) => `  ${n.code}\t${n.name}\t${n.padCount} pad(s)`)
          .join('\n');
        return text(`${sk.text}\nnets (code, name, pads):\n${nets || '  (none)'}`);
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
          .describe(
            "Leave out zone fill polygons (default true). They are most of a board's bytes.",
          ),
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
        return text(
          lines.length
            ? `${lines.length} unconnected pair(s)\n${lines.join('\n')}`
            : 'fully routed',
        );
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
        return text(
          JSON.stringify({ version: String(r.version), added: r.upserted.length }, null, 2),
        );
      },
    },
    {
      name: 'add_via',
      title: 'Add a via',
      description:
        'Add a through via between two layers. Diameter and drill are internal units (nanometres).',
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
        return text(
          JSON.stringify({ version: String(r.version), added: r.upserted.length }, null, 2),
        );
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
        return text(
          JSON.stringify(
            { version: String(r.version), moved: r.upserted.length, notices: r.notices },
            null,
            2,
          ),
        );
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
          operations: [
            { op: { case: 'delete', value: { items: a.ids.map((value) => ({ value })) } } },
          ],
        });
        return text(
          JSON.stringify({ version: String(r.version), removed: r.removed.length }, null, 2),
        );
      },
    },
    {
      name: 'undo',
      title: 'Undo the last edit',
      description:
        "Undo one edit on the engine's own undo stack. Each tool call is one undo step, so this reverses " +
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
        'the result out, after editing. For a board it also returns the `.kicad_pro` text: netclasses, DRC ' +
        'severities and exclusions live in the project, not in the board, so a caller that set any of them ' +
        'must save both.',
      inputSchema: { session: sessionArg },
      handler: async ({ session }) => {
        const doc = engine.resolve(session);
        const r = await engine.client.saveDocument({ session: doc.session });
        if (!r.projectText) return text(r.text);
        return text(
          `${r.text}\n\n/* ---- ${doc.fileName.replace(/\.kicad_pcb$/, '')}.kicad_pro ---- */\n${r.projectText}`,
        );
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

        const lines = r.diagnostics.map((d) => {
          const at = `@(${d.position?.x},${d.position?.y})`;
          const rule = d.rule ? ` (${d.rule})` : '';
          // The exclusion key is what silences this one finding; without it the
          // only way to stop it is to demote the whole rule.
          const key = d.exclusionKey ? ` key=${d.exclusionKey}` : '';
          return `[${d.severity}] ${d.message}${rule} ${at}${key}`;
        });
        return text(`${r.diagnostics.length} violation(s)\n${lines.join('\n')}`);
      },
    },

    // ---------------------------------------------------------------------
    // Capabilities the engine solves rather than applies
    // ---------------------------------------------------------------------
    {
      name: 'place_footprints',
      title: 'Place footprints by reference',
      description:
        'Place footprints on the board by their reference designator, e.g. "C101". Position is internal units ' +
        '(nanometres). Rotation is degrees counter-clockwise; side "B" flips the part to the back. Every ' +
        'placement in one call is one undo step. Names that do not exist are reported, and the rest still land.',
      inputSchema: {
        session: sessionArg,
        placements: z
          .array(
            z.object({
              ref: z.string().describe('The footprint\'s reference, e.g. "C101".'),
              x: z.number().describe('X position, internal units.'),
              y: z.number().describe('Y position, internal units.'),
              rotation: z.number().optional().describe('Degrees, counter-clockwise.'),
              side: z.enum(['F', 'B']).optional().describe('Which side the part belongs on.'),
            }),
          )
          .describe('The placements, all applied as one edit.'),
      },
      handler: async (a) => {
        const doc = engine.resolve(a.session);
        const r = await engine.client.placeFootprints({
          session: doc.session,
          items: a.placements.map((p) => ({
            ref: p.ref,
            at: { x: iu(p.x), y: iu(p.y) },
            ...(p.rotation !== undefined ? { rotation: p.rotation } : {}),
            ...(p.side !== undefined ? { back: p.side === 'B' } : {}),
          })),
        });
        return text(
          JSON.stringify({ applied: r.applied, errors: r.errors, notes: r.notes }, null, 2),
        );
      },
    },
    {
      name: 'route',
      title: 'Route between two points',
      description:
        'Route a connection from one point to another on a named layer ("F.Cu", "B.Cu"), optionally through ' +
        'waypoints. The engine runs the same interactive router the editor uses: it tries walkaround then ' +
        'shove, and if it cannot reach the target the board is left untouched and it says why. This is the ' +
        'tool for laying copper between pads you have located with read_region.',
      inputSchema: {
        session: sessionArg,
        fromX: z.number(),
        fromY: z.number(),
        toX: z.number(),
        toY: z.number(),
        layer: z.string().describe('Layer name, e.g. "F.Cu".'),
        through: z
          .array(z.object({ x: z.number(), y: z.number() }))
          .optional()
          .describe('Waypoints in order.'),
      },
      handler: async (a) => {
        const doc = engine.resolve(a.session);
        const r = await engine.client.route({
          session: doc.session,
          from: { x: iu(a.fromX), y: iu(a.fromY) },
          to: { x: iu(a.toX), y: iu(a.toY) },
          layer: a.layer,
          through: (a.through ?? []).map((p) => ({ x: iu(p.x), y: iu(p.y) })),
          ...(a.width === undefined ? {} : { width: iu(a.width) }),
        });
        return r.applied > 0
          ? text(`routed on ${a.layer}`)
          : fail(`not routed: ${r.errors.join('; ') || 'the router could not reach the target'}`);
      },
    },
    {
      name: 'add_zone',
      title: 'Add a copper zone',
      description:
        'Add a zone (copper pour) on a layer for a net, from an outline of at least three points. The outline ' +
        'is not filled by this call -- use fill_zones afterwards, because filling is the expensive half and a ' +
        'caller may want to add several zones before paying for it once.',
      inputSchema: {
        session: sessionArg,
        net: z.number().describe('Net code.'),
        netName: z.string().describe('Net name, e.g. "GND".'),
        layer: z.string().describe('Layer name, e.g. "F.Cu".'),
        outline: z
          .array(z.object({ x: z.number(), y: z.number() }))
          .describe('Outline points in order, internal units, at least three.'),
        minThickness: z.number().optional().describe('Minimum thickness, internal units.'),
        clearance: z.number().optional().describe('Local clearance, internal units.'),
        priority: z.number().optional().describe('Fill priority; higher wins.'),
      },
      handler: async (a) => {
        const doc = engine.resolve(a.session);
        const r = await engine.client.addZone({
          session: doc.session,
          net: a.net,
          netName: a.netName,
          layer: a.layer,
          outline: a.outline.map((p) => ({ x: iu(p.x), y: iu(p.y) })),
          ...(a.minThickness !== undefined ? { minThickness: iu(a.minThickness) } : {}),
          ...(a.clearance !== undefined ? { clearance: iu(a.clearance) } : {}),
          ...(a.priority !== undefined ? { priority: a.priority } : {}),
        });
        return r.applied > 0 ? text(r.notes.join('; ') || 'zone added') : fail(r.errors.join('; '));
      },
    },
    {
      name: 'fill_zones',
      title: 'Fill every zone',
      description:
        'Pour copper into every zone on the board. Seconds on a dense board; run it after adding or moving ' +
        'copper, because a fill computed before an edit is stale the moment it lands.',
      inputSchema: { session: sessionArg },
      handler: async ({ session }) => {
        const doc = engine.resolve(session);
        const r = await engine.client.fillZones({ session: doc.session });
        return r.applied > 0 || r.errors.length === 0
          ? text(r.notes.join('; ') || 'filled')
          : fail(r.errors.join('; '));
      },
    },

    {
      name: 'update_from_netlist',
      title: 'Update the board from the schematic netlist',
      description:
        "KiCad's *Update PCB from Schematic*, headless: walk the netlist and give every pad the net the " +
        'schematic says it has, adding nets the board lacks. `dryRun` runs the same walk and reports the ' +
        'same lines but writes nothing — that is the check DRC cannot make, because a pad on the wrong net ' +
        'clears perfectly. A part the board does not have can be supplied as `.kicad_mod` text in ' +
        '`footprints`, keyed by the reference the netlist uses; without it the part is reported missing.',
      inputSchema: {
        session: sessionArg,
        netlist: z
          .string()
          .describe('The KiCad s-expression netlist, as export_schematic writes it.'),
        dryRun: z.boolean().optional().describe('Report only; change nothing. Default false.'),
        footprints: z
          .array(z.object({ ref: z.string(), text: z.string() }))
          .optional()
          .describe('Footprints to add, as .kicad_mod text, keyed by reference.'),
        deleteUnusedFootprints: z
          .boolean()
          .optional()
          .describe('Delete board footprints the netlist no longer has. Default false.'),
        updateFields: z
          .boolean()
          .optional()
          .describe('Update reference/value fields from the netlist. Default false.'),
      },
      handler: async ({
        session,
        netlist,
        dryRun,
        footprints,
        deleteUnusedFootprints,
        updateFields,
      }) => {
        const doc = engine.resolve(session);
        const r = await engine.client.updateFromNetlist({
          session: doc.session,
          netlistText: netlist,
          dryRun: dryRun ?? false,
          replaceFootprints: false,
          deleteUnusedFootprints: deleteUnusedFootprints ?? false,
          updateFields: updateFields ?? false,
          lookupByTimestamp: false,
          footprints: footprints ?? [],
        });
        const head =
          `${dryRun ? 'dry run: ' : ''}${r.netlistPins} pin(s) in the netlist, ` +
          `${r.changedPads} pad(s) ${dryRun ? 'would change' : 'changed'}, ` +
          `${r.addedFootprints} footprint(s) added, ${r.errors} error(s), ${r.warnings} warning(s)`;
        const lines = r.lines.map((l) => `  ${l.severity}: ${l.message}`).join('\n');
        return text(lines ? `${head}\n${lines}` : head);
      },
    },

    {
      name: 'find_items',
      title: 'Find items by what they are',
      description:
        'Answer "which pads are on SW", "where is U3", "what copper is on B.Cu" — the question you have ' +
        'before you edit something. Filters are ANDed and all optional: `types` (footprint, pad, track, ' +
        'via, zone, graphic, text), `refs`, `pads`, `nets`, `layers`, a `region`, and a `limit`. Each ' +
        'match comes back with the UUID an edit needs, its net, layer and position. `total` counts the ' +
        'matches before `limit`.',
      inputSchema: {
        session: sessionArg,
        types: z.array(z.string()).optional(),
        refs: z.array(z.string()).optional().describe('Footprint references, e.g. ["U3"].'),
        pads: z.array(z.string()).optional().describe('Pad numbers, e.g. ["1"].'),
        nets: z.array(z.string()).optional().describe('Net names, e.g. ["/SW"].'),
        layers: z.array(z.string()).optional().describe('Layer names, e.g. ["F.Cu"].'),
        region: z
          .object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() })
          .optional()
          .describe('Only items inside this box, internal units.'),
        limit: z.number().optional().describe('Stop after this many; 0 (default) means all.'),
      },
      handler: async (a) => {
        const doc = engine.resolve(a.session);
        const r = await engine.client.queryItems({
          session: doc.session,
          types: a.types ?? [],
          refs: a.refs ?? [],
          pads: a.pads ?? [],
          nets: a.nets ?? [],
          layers: a.layers ?? [],
          limit: a.limit ?? 0,
          ...(a.region
            ? {
                region: {
                  origin: { x: iu(a.region.x), y: iu(a.region.y) },
                  size: { x: iu(a.region.width), y: iu(a.region.height) },
                },
              }
            : {}),
        });

        if (r.items.length === 0) return text('no items match');
        const header = `${r.items.length} of ${r.total} match(es)`;
        const rows = r.items.map((i) => {
          const where = `${(Number(i.at?.x ?? 0n) / 1e6).toFixed(2)},${(Number(i.at?.y ?? 0n) / 1e6).toFixed(2)}`;
          const who = [i.ref, i.pad ? `pad ${i.pad}` : '', i.net ? `net ${i.net}` : '', i.layer]
            .filter(Boolean)
            .join(' ');
          const size = i.size ? ` ${i.size}` : '';
          return `  ${i.type} ${who} @ ${where}${size} [${i.id}]`;
        });
        return text([header, ...rows].join('\n'));
      },
    },
    {
      name: 'read_settings',
      title: 'Read the design rules',
      description:
        'Netclasses (clearance, track width, via size, and the nets each owns), every DRC rule with its ' +
        'severity and error code, and the board-wide minimums. Read this before asking for a tighter ' +
        'board: the clearance DRC uses is the netclass you are about to see.',
      inputSchema: { session: sessionArg },
      handler: async ({ session }) => {
        const doc = engine.resolve(session);
        const r = await engine.client.getSettings({ session: doc.session });
        const mm = (v: bigint | undefined): string => (Number(v ?? 0n) / 1e6).toFixed(3);
        const classes = r.netclasses.map(
          (n) =>
            `  ${n.isDefault ? '*' : ' '}${n.name}: clearance ${mm(n.clearance)}, track ${mm(n.trackWidth)}, ` +
            `via ${mm(n.viaDiameter)}/${mm(n.viaDrill)}${n.nets.length ? ` — ${n.nets.join(', ')}` : ''}`,
        );
        const ignored = r.severities.filter((s) => s.severity !== 'error');
        const ruleLines = ignored.map((s) => `  ${s.rule}: ${s.severity} (code ${s.errorCode})`);
        return text(
          [
            `netclasses (* = default):\n${classes.join('\n') || '  (none)'}`,
            `rules that are not errors:\n${ruleLines.join('\n') || '  (all errors)'}`,
            `excluded violations: ${(r.exclusions ?? []).length}`,
            `board minimums: clearance ${mm(r.minClearance)}, track ${mm(r.minTrackWidth)}, ` +
              `via ${mm(r.minViaDiameter)}, hole ${mm(r.minThroughHole)}, ` +
              `copper-to-edge ${mm(r.copperEdgeClearance)}, silk ${mm(r.silkClearance)}`,
          ].join('\n\n'),
        );
      },
    },
    {
      name: 'update_settings',
      title: 'Change design rules',
      description:
        'Set a netclass (clearance, track width, via size) and the nets it owns, a DRC rule to error / ' +
        'warning / ignore, or a board-wide minimum. This is what makes "route the power path at 0.6 mm ' +
        'with 0.3 mm clearance" a request: the router reads the netclass it is handed and DRC reads the ' +
        'same numbers, so tightening one tightens the other. Netclasses are project data in KiCad, so ' +
        'these edits live in this session and are not written into the .kicad_pcb.',
      inputSchema: {
        session: sessionArg,
        netclass: z
          .object({
            name: z.string().optional().describe('Empty or "Default" edits the default class.'),
            clearance: z.number().optional().describe('Internal units, e.g. 300000 for 0.3 mm.'),
            trackWidth: z.number().optional(),
            viaDiameter: z.number().optional(),
            viaDrill: z.number().optional(),
            nets: z.array(z.string()).optional().describe('Nets to assign to this class.'),
          })
          .optional(),
        severities: z
          .array(z.object({ rule: z.string(), severity: z.enum(['error', 'warning', 'ignore']) }))
          .optional()
          .describe('Rule ids as read_settings prints them, e.g. silk_overlap.'),
        exclude: z
          .array(z.string())
          .optional()
          .describe(
            'Exclusion keys, from run_drc: silence these violations, not their whole rule.',
          ),
        include: z.array(z.string()).optional().describe('Exclusion keys to bring back.'),
        minClearance: z.number().optional(),
        minTrackWidth: z.number().optional(),
        minViaDiameter: z.number().optional(),
        minThroughHole: z.number().optional(),
        copperEdgeClearance: z.number().optional(),
        silkClearance: z.number().optional(),
      },
      handler: async (a) => {
        const doc = engine.resolve(a.session);
        const r = await engine.client.updateSettings({
          session: doc.session,
          netclasses: a.netclass
            ? [
                {
                  name: a.netclass.name ?? '',
                  ...(a.netclass.clearance === undefined
                    ? {}
                    : { clearance: iu(a.netclass.clearance) }),
                  ...(a.netclass.trackWidth === undefined
                    ? {}
                    : { trackWidth: iu(a.netclass.trackWidth) }),
                  ...(a.netclass.viaDiameter === undefined
                    ? {}
                    : { viaDiameter: iu(a.netclass.viaDiameter) }),
                  ...(a.netclass.viaDrill === undefined
                    ? {}
                    : { viaDrill: iu(a.netclass.viaDrill) }),
                  nets: a.netclass.nets ?? [],
                },
              ]
            : [],
          severities: a.severities ?? [],
          exclude: a.exclude ?? [],
          include: a.include ?? [],
          ...(a.minClearance === undefined ? {} : { minClearance: iu(a.minClearance) }),
          ...(a.minTrackWidth === undefined ? {} : { minTrackWidth: iu(a.minTrackWidth) }),
          ...(a.minViaDiameter === undefined ? {} : { minViaDiameter: iu(a.minViaDiameter) }),
          ...(a.minThroughHole === undefined ? {} : { minThroughHole: iu(a.minThroughHole) }),
          ...(a.copperEdgeClearance === undefined
            ? {}
            : { copperEdgeClearance: iu(a.copperEdgeClearance) }),
          ...(a.silkClearance === undefined ? {} : { silkClearance: iu(a.silkClearance) }),
        });
        const applied = r.applied ?? 0;
        const notes = r.notes ?? [];
        const errors = r.errors ?? [];
        if (applied === 0 || errors.length > 0) {
          return fail([`${applied} change(s) applied`, ...notes, ...errors].join('\n'));
        }
        return text([`${applied} change(s) applied`, ...notes].join('\n'));
      },
    },

    {
      name: 'run_jobset',
      title: 'Run a .kicad_jobset batch',
      description:
        'Run a jobset — the batch of fabrication jobs and output destinations KiCad stores in a ' +
        '`.kicad_jobset` — against the open document: a board for its export jobs, a schematic ' +
        'for the schematic jobs (BOM, netlist, plot, ERC). Returns each destination with its ' +
        'files and each job with what it did. A job that needs the other document, or a type ' +
        'this build has not ported, is named in the report and the rest of the batch still runs. ' +
        '`dryRun` walks the same destinations and jobs without producing a byte.',
      inputSchema: {
        session: sessionArg,
        text: z.string().describe('The .kicad_jobset text, as it is on disk.'),
        fileName: z.string().optional().describe('Only used to name the run in the report.'),
        only: z
          .array(z.string())
          .optional()
          .describe('Destination ids or descriptions; empty means every destination.'),
        dryRun: z.boolean().optional().describe('Report only; produce nothing. Default false.'),
      },
      handler: async ({ session, text: jobsetText, fileName, only, dryRun }) => {
        const doc = engine.resolve(session);
        const r = await engine.client.runJobset({
          session: doc.session,
          text: jobsetText,
          fileName: fileName ?? 'jobset.kicad_jobset',
          only: only ?? [],
          dryRun: dryRun ?? false,
        });

        const lines: string[] = [];
        for (const d of r.destinations) {
          lines.push(
            `${d.ok ? 'ok  ' : 'FAIL'} ${d.description} (${d.type}) -> ${d.resolvedOutputPath}`,
          );
          for (const job of d.jobs) {
            lines.push(`       ${job.ok ? 'ok  ' : 'FAIL'} ${job.type} ${job.id}`);
            for (const message of job.messages) lines.push(`            ${message}`);
          }
          for (const error of d.errors) lines.push(`       error: ${error}`);
          for (const file of d.files) {
            lines.push(`       ${file.name} (${Buffer.from(file.bytes).length} bytes)`);
          }
        }
        for (const problem of r.problems) lines.push(`file: ${problem.path}: ${problem.message}`);

        if (lines.length === 0) return text('the jobset has no destinations');
        return text(`${dryRun ? 'dry run: ' : ''}\n${lines.join('\n')}`);
      },
    },

    // ---------------------------------------------------------------------
    // The kicad-cli command jobs, run by name against one document
    // ---------------------------------------------------------------------
    {
      name: 'open_footprint',
      title: 'Open a footprint',
      description:
        'Open one `.kicad_mod` as a session. The footprint jobs (`fp_export_svg`, `fp_upgrade`) read it; ' +
        'the board and schematic tools refuse it by name.',
      inputSchema: {
        fileName: z.string().describe('The footprint file name, e.g. "R_0603.kicad_mod".'),
        text: z.string().describe('The footprint file\'s full text.'),
      },
      handler: async ({ fileName, text: footprintText }) => {
        const doc = await engine.open(fileName, footprintText, DocumentKind.FOOTPRINT);
        return text(JSON.stringify({ session: doc.session, summary: doc.summary }, null, 2));
      },
    },
    {
      name: 'open_symbol',
      title: 'Open a symbol library',
      description:
        'Open a `.kicad_sym` as a session. The symbol jobs (`sym_export_svg`, `sym_upgrade`) read it; ' +
        'every other tool refuses it by name.',
      inputSchema: {
        fileName: z.string().describe('The library file name, e.g. "Device.kicad_sym".'),
        text: z.string().describe("The library file's full text."),
      },
      handler: async ({ fileName, text: libraryText }) => {
        const doc = await engine.open(fileName, libraryText, DocumentKind.SYMBOL);
        return text(JSON.stringify({ session: doc.session, summary: doc.summary }, null, 2));
      },
    },
    {
      name: 'run_job',
      title: 'Run one job by name',
      description:
        'Run one job against the open document, the counterpart of a `kicad-cli` command: ' +
        '`fp_export_svg` and `fp_upgrade` on a footprint, `sym_export_svg` and `sym_upgrade` on a symbol ' +
        'library, `upgrade` and `pythonbom` on a schematic, and the jobset types too. Returns `ok`, ' +
        'the job\'s messages, and every file as base64.',
      inputSchema: {
        session: sessionArg,
        type: z
          .string()
          .describe('The job registry name, e.g. "fp_export_svg", "fp_upgrade", "upgrade".'),
        settings: z
          .record(z.string(), z.unknown())
          .optional()
          .describe('The job settings object, as a jobset would store it.'),
      },
      handler: async ({ session, type, settings }) => {
        const doc = engine.resolve(session);
        const r = await engine.client.runJob({
          session: doc.session,
          type,
          settingsJson: settings ? JSON.stringify(settings) : '',
          fileName: '',
        });

        return text(
          JSON.stringify(
            {
              ok: r.ok,
              messages: r.messages,
              files: r.files.map((file) => ({
                name: file.name,
                bytes: Buffer.from(file.bytes).toString('base64'),
              })),
            },
            null,
            2,
          ),
        );
      },
    },

    // ---------------------------------------------------------------------
    // Schematics, ERC and manufacturing outputs
    // ---------------------------------------------------------------------
    {
      name: 'open_schematic',
      title: 'Open a schematic',
      description:
        'Open a KiCad schematic hierarchy. `text` is the root `.kicad_sch`; `sheets` carries every child ' +
        'sheet it includes, keyed by file name, because a hierarchy cannot load without them. Returns a ' +
        'session id and how many sheets and items it found.',
      inputSchema: {
        fileName: z.string().describe('The root sheet\'s file name, e.g. "board.kicad_sch".'),
        text: z.string().describe("The root sheet's full text."),
        sheets: z
          .record(z.string(), z.string())
          .optional()
          .describe('Child sheets by file name. Omit for a flat schematic.'),
      },
      handler: async (a) => {
        const doc = await engine.open(a.fileName, a.text, DocumentKind.SCHEMATIC, a.sheets ?? {});
        return text(JSON.stringify({ session: doc.session, summary: doc.summary }, null, 2));
      },
    },
    {
      name: 'save_schematic',
      title: 'Save the schematic',
      description:
        'Write the schematic hierarchy back out as KiCad text, as a save would, and list the sheets it covers.',
      inputSchema: { session: sessionArg },
      handler: async ({ session }) => {
        const doc = engine.resolve(session);
        const r = await engine.client.saveSchematic({ session: doc.session });
        return text(
          `${(r.sheets ?? []).length} sheet(s): ${(r.sheets ?? []).join(', ')}\n\n${r.text}`,
        );
      },
    },
    {
      name: 'run_erc',
      title: 'Run an electrical rules check',
      description:
        'Run ERC on a schematic session and return every finding: severity, the check that fired, the ' +
        'message and the items involved (pins as REF.PIN). An empty list means the design is clean. Note ' +
        'that "library not found" warnings are expected when the symbol libraries were not supplied.',
      inputSchema: { session: sessionArg },
      handler: async ({ session }) => {
        const doc = engine.resolve(session);
        const started = await engine.client.startErc({ session: doc.session });

        for (;;) {
          const st = await engine.client.getErcStatus({ job: started.job });
          if (st.state !== 1 /* RUNNING */) {
            if (st.state === 3 || st.state === 4) return fail(st.error || 'ERC failed');
            break;
          }
          await new Promise((r) => setTimeout(r, 400));
        }

        const r = await engine.client.getErcResult({ job: started.job });
        if (r.diagnostics.length === 0) return text('ERC clean');

        const lines = r.diagnostics.map(
          (d) =>
            `[${d.severity}] ${d.rule || d.message}${d.items.length ? `  (${d.items.map((i) => i.value).join(', ')})` : ''}`,
        );
        return text(`${r.diagnostics.length} finding(s)\n${lines.join('\n')}`);
      },
    },
    {
      name: 'export_board',
      title: 'Export fabrication files',
      description:
        'Produce the files a fabricator or a mechanical engineer needs: copper and mask Gerbers, Excellon ' +
        'drill files, the pick-and-place position file, the board as VRML, and the board as a STEP solid. ' +
        'Returns every file with its name and base64 content. Name a format to get only that one; name none ' +
        'to get the fabrication set (Gerbers, drill, position). STEP is opt-in by name because it drives a ' +
        'CAD kernel and takes seconds on a real board, where the others take milliseconds.',
      inputSchema: {
        session: sessionArg,
        gerbers: z.boolean().optional().describe('Copper, mask, silk, paste and outline Gerbers.'),
        drill: z.boolean().optional().describe('Excellon drill files.'),
        position: z.boolean().optional().describe('Pick-and-place, front and back.'),
        vrml: z.boolean().optional().describe('The board as VRML, for a 3D viewer.'),
        svg: z
          .boolean()
          .optional()
          .describe(
            'The board as one SVG, every plotted layer in its own colour and in its own ' +
              '<g data-layer="…"> group. The way to look at your own work without a plotter.',
          ),
        step: z
          .boolean()
          .optional()
          .describe(
            'The board as a STEP AP214 solid: the format a mechanical engineer imports. Slower than ' +
              'the others; ask for it explicitly.',
          ),
        step_fuse: z
          .boolean()
          .optional()
          .describe(
            'With step: fuse coplanar copper into one solid per layer. On by default, because a few ' +
              'thousand separate islands make the file enormous and slow to write. Pass false to keep ' +
              'each pad and track as its own solid.',
          ),
        step_board_only: z
          .boolean()
          .optional()
          .describe('With step: leave out the substrate and export only the artwork.'),
        step_copper: z
          .boolean()
          .optional()
          .describe(
            'With step: also model pads, tracks, vias and zones as copper solids. Off by default, as ' +
              'in `kicad-cli pcb export step`: a mechanical fit check does not need them, and a dense ' +
              'board then takes minutes rather than a second.',
          ),
      },
      handler: async (a) => {
        const doc = engine.resolve(a.session);
        const r = await engine.client.export({
          session: doc.session,
          gerbers: a.gerbers ?? false,
          drill: a.drill ?? false,
          position: a.position ?? false,
          vrml: a.vrml ?? false,
          svg: a.svg ?? false,
          step: a.step ?? false,
          stepFuse: a.step_fuse ?? true,
          stepBoardOnly: a.step_board_only ?? false,
          pads: a.step_copper ?? false,
          tracksVias: a.step_copper ?? false,
          zones: a.step_copper ?? false,
        });

        // A ceiling on what one reply may carry.
        //
        // MCP crosses a pipe and a host reads whole messages; a 16 MB base64
        // payload closes the connection outright, which takes the server down
        // with it -- the caller sees "connection closed", not an error. A gerber
        // set is comfortably under this; a VRML of a real board is not, and
        // saying so is far better than dying.
        const total = r.files.reduce((n, f) => n + f.bytes.length * 1.34, 0);
        if (total > 8 * 1024 * 1024) {
          const biggest = r.files.reduce((m, f) => Math.max(m, f.bytes.length), 0);
          return fail(
            `the result is about ${(total / 1048576).toFixed(1)} MB, too large for one MCP reply ` +
              `(largest file ${(biggest / 1048576).toFixed(1)} MB). Ask for a format at a time: a ` +
              `board's VRML and STEP are both tens of megabytes on a large board.`,
          );
        }

        const files = r.files.map((f) => ({
          name: f.name,
          bytes: Buffer.from(f.bytes).toString('base64'),
        }));

        return text(JSON.stringify({ count: files.length, files }, null, 2));
      },
    },

    {
      name: 'export_schematic',
      title: 'Export schematic drawings and data',
      description:
        'Produce the outputs a schematic is consumed as: SVG and PDF plots of the drawing, the KiCad ' +
        's-expression netlist, and the bill of materials as CSV. Returns every file with its name and ' +
        'base64 content. Name one or more formats; name none to get all four. SVG is one file per sheet ' +
        '(a hierarchy gets one per page), PDF is a single document with a page per sheet, and the ' +
        'netlist and BOM each cover the whole hierarchy in one file.',
      inputSchema: {
        session: sessionArg,
        svg: z.boolean().optional().describe('The drawing as SVG, one file per sheet.'),
        pdf: z.boolean().optional().describe('The drawing as one PDF, a page per sheet.'),
        netlist: z
          .boolean()
          .optional()
          .describe(
            'The KiCad s-expression netlist, the format "Update PCB from Schematic" reads.',
          ),
        bom: z
          .boolean()
          .optional()
          .describe('The bill of materials as CSV, grouped across sheets.'),
        color: z
          .boolean()
          .optional()
          .describe('Plots in colour. Default true; false is black and white, as for a datasheet.'),
        drawing_sheet: z
          .boolean()
          .optional()
          .describe('Plot the page border and title block. Default true.'),
        background: z
          .boolean()
          .optional()
          .describe('Fill the page with the theme background. Default true.'),
        page_size: z
          .enum(['auto', 'A4', 'A'])
          .optional()
          .describe("Plot on the schematic's own page (default) or scaled onto A4 / A."),
        bom_group_by: z
          .array(z.string())
          .optional()
          .describe('BOM grouping fields. Default ["Value", "Footprint"].'),
        bom_include_dnp: z
          .boolean()
          .optional()
          .describe('Include Do Not Populate parts as flagged rows. Default false.'),
      },
      handler: async (a) => {
        const doc = engine.resolve(a.session);

        const wanted = {
          svg: a.svg ?? false,
          pdf: a.pdf ?? false,
          netlist: a.netlist ?? false,
          bom: a.bom ?? false,
        };
        const all = !wanted.svg && !wanted.pdf && !wanted.netlist && !wanted.bom;

        const options = JSON.stringify({
          color: a.color ?? true,
          drawingSheet: a.drawing_sheet ?? true,
          background: a.background ?? true,
          pageSize: a.page_size ?? 'auto',
          bomGroupBy: a.bom_group_by,
          bomIncludeDnp: a.bom_include_dnp ?? false,
        });

        const kinds: [number, string][] = [
          [6 /* SVG */, 'svg'],
          [7 /* PDF */, 'pdf'],
          [5 /* NETLIST */, 'netlist'],
          [3 /* BOM */, 'bom'],
        ];

        const files: { name: string; bytes: string }[] = [];
        const problems: string[] = [];

        for (const [kind, name] of kinds) {
          if (!all && !wanted[name as keyof typeof wanted]) continue;

          const started = await engine.client.startExport({
            session: doc.session,
            kind,
            optionsJson: options,
          });

          for (;;) {
            const st = await engine.client.getExportStatus({ job: started.job });
            if (st.state !== 1 /* RUNNING */) {
              if (st.state === 3 || st.state === 4) {
                problems.push(`${name}: ${st.error || 'export failed'}`);
              }
              break;
            }
            await new Promise((r) => setTimeout(r, 300));
          }

          if (problems.some((p) => p.startsWith(`${name}:`))) continue;

          const r = await engine.client.getExportResult({ job: started.job });

          for (const f of r.files) {
            files.push({ name: f.name, bytes: Buffer.from(f.content).toString('base64') });
          }
        }

        if (files.length === 0) {
          return fail(problems.length ? problems.join('\n') : 'nothing to export');
        }

        // The same reply ceiling as `export_board`: an MCP host reads whole
        // messages, and an oversized one closes the connection rather than
        // reporting an error. A plotted A0 sheet can reach it.
        const total = files.reduce((n, f) => n + f.bytes.length, 0);
        if (total > 8 * 1024 * 1024) {
          return fail(
            `the result is about ${(total / 1048576).toFixed(1)} MB, too large for one MCP reply. ` +
              'Ask for one format at a time.',
          );
        }

        const lines = [
          `${files.length} file(s)${problems.length ? `, ${problems.length} problem(s)` : ''}`,
        ];
        if (problems.length) lines.push(`problems:\n  ${problems.join('\n  ')}`);
        lines.push(JSON.stringify({ files }, null, 2));
        return text(lines.join('\n'));
      },
    },
    {
      name: 'edit_schematic',
      title: 'Edit the schematic',
      description:
        'Apply one or more `zsch` lines to the schematic. The language is compact and positional, coordinates ' +
        'in millimetres:\n' +
        '  sym R1 Device:R @50.8,50.8 val=10k fp=Resistor_SMD:R_0402_1005Metric\n' +
        '  sym C1 Device:C @76.2,76.2 val=100n r90\n' +
        '  net MID R1.2 C1.1\n' +
        '  note "TODO: check C3" @10,10\n' +
        '  box "Power" @20,20 60,40\n' +
        '  del R1\n' +
        'One call is one undo step. A line that fails applies nothing and the errors name it. Symbols must ' +
        "exist in the schematic's libraries; a missing one is reported by name.",
      inputSchema: {
        session: sessionArg,
        zsch: z.string().describe('The batch, one line per operation. Newlines separate lines.'),
      },
      handler: async (a) => {
        const doc = engine.resolve(a.session);
        const r = await engine.client.editSchematic({ session: doc.session, zsch: a.zsch });
        const lines = [`applied ${r.applied} line(s)`];
        if (r.errors.length) lines.push(`errors:\n  ${r.errors.join('\n  ')}`);
        if (r.hints.length) lines.push(`hints:\n  ${r.hints.join('\n  ')}`);
        return r.applied > 0 || r.errors.length === 0
          ? text(lines.join('\n'))
          : fail(lines.join('\n'));
      },
    },
    {
      name: 'undo_schematic',
      title: 'Undo the last schematic edit',
      description:
        'Undo one schematic edit. Says how many edits remain, so a caller can tell when it has gone back far ' +
        'enough. Reports plainly when there is nothing to undo rather than failing.',
      inputSchema: { session: sessionArg },
      handler: async ({ session }) => {
        const doc = engine.resolve(session);
        const r = await engine.client.undoSchematic({ session: doc.session });
        return text(r.applied ? `undone (${r.depth} edit(s) remain)` : 'nothing to undo');
      },
    },
    {
      name: 'redo_schematic',
      title: 'Redo an undone schematic edit',
      description: 'Redo the most recently undone schematic edit.',
      inputSchema: { session: sessionArg },
      handler: async ({ session }) => {
        const doc = engine.resolve(session);
        const r = await engine.client.redoSchematic({ session: doc.session });
        return text(r.applied ? `redone (${r.depth} edit(s) on the stack)` : 'nothing to redo');
      },
    },
  ];

  return all;
}
