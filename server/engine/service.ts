// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * The `EngineService` implementation over the session store.
 *
 * ### Where the work happens
 *
 * Every method here runs the engine directly, on the server, with no DOM. That
 * is possible because the engines were already written to run headless -- the
 * repo's own `qa/unittests/pcbnew/board_commit.test.ts` drives a full
 * edit/undo/redo cycle through a window-less frame, and
 * `pcbnew/browser/drc_job.ts` runs a whole DRC with no browser at all. This
 * file is the RPC surface over that.
 *
 * ### Why jobs are separate calls
 *
 * DRC took 44 seconds on a 3 MB board. A single RPC that long is a request a
 * proxy will time out and a user cannot cancel. So the expensive operations
 * start a job and are polled: `StartDrc` returns at once, `GetDrcStatus` says
 * how far along it is, `GetDrcResult` collects. The job registry is here rather
 * than in the session store because a job outlives the call that started it and
 * dies with the process.
 */

import { randomUUID } from 'node:crypto';
import type { ServiceImpl } from '@connectrpc/connect';
import { Code, ConnectError } from '@connectrpc/connect';
import type { EngineService } from '@vyzorix/designer/src/gen/vyzorix/engine/v1/engine_pb.js';
import { ExportKind, JobState } from '@vyzorix/designer/src/gen/vyzorix/engine/v1/engine_pb.js';
import { runDrcJob } from '@vyzorix/pcbnew/browser/drc_job.js';
import {
  documentText,
  findItem,
  itemText,
  itemsInRegion,
  skeletonText,
  ratsnestInRegion,
  type SessionStore,
  summarise,
  requireBoard,
  BOARD_COMMIT,
  type PCB_LAYER_ID,
  PCB_TRACK,
  PCB_VIA,
  type Session,
} from './sessions.js';
import { addZone, fillZones, placeFootprints, routeBetween } from './edits.js';
import { updateFromNetlist } from './netlist_update.js';
import { queryItems } from './query.js';
import { projectTextFor, readSettings, updateSettings } from './settings.js';
import { executorsForSession, runJobsetForSession, runJobsetForSessions } from './jobset_run.js';
import { applyConstraintSet, clearConstraintSet, constraintReport, effectiveRulesText } from './constraints.js';
import { dragTo, finishDrag, startDrag } from './drag.js';
import type { LiveFeedback as LiveFeedbackValue } from '@vyzorix/pcbnew/constraints/live_electrical.js';
import { serialiseConstraintSet } from '@vyzorix/common/constraints/constraint_file.js';
import { JOB_REGISTRY, type JOB_DOCUMENT_KIND } from '@vyzorix/common/jobs/job_registry.js';
import {
  exportDrill,
  exportGerbers,
  exportPosition,
  exportStep,
  exportSvg,
  exportVrml,
} from './exporters.js';
import {
  schematicBomOutput,
  schematicNetlistOutput,
  schematicPdfOutput,
  schematicSvgOutput,
  type SchematicExportOptions,
} from './sch_exports.js';
import {
  editSchematic,
  redoSchematic,
  runErc,
  schematicText,
  schematicUndoDepth,
  undoSchematic,
  serializeSchematicSession,
  summariseSchematic,
} from './schematic.js';

/**
 * The net code an edit asked for, or 0 when the board has no such net.
 *
 * A code that names nothing is worse than no code: it makes copper that looks
 * connected and is not, which is exactly what the ratsnest then reports at the
 * far end of the board. Falling back to 0 says "no net" plainly.
 */
function wantedNetCode(aBoard: Session['board'], aCode: number): number {
  return aCode > 0 && aBoard.GetNetInfo().GetNetItem(aCode) ? aCode : 0;
}

/** `BoardSettings` as the wire carries it: bigints for internal units. */
function toWireSettings(aSettings: ReturnType<typeof readSettings>) {
  return {
    netclasses: aSettings.netclasses.map((n) => ({
      name: n.name,
      clearance: BigInt(n.clearance),
      trackWidth: BigInt(n.trackWidth),
      viaDiameter: BigInt(n.viaDiameter),
      viaDrill: BigInt(n.viaDrill),
      diffPairWidth: BigInt(n.diffPairWidth),
      diffPairGap: BigInt(n.diffPairGap),
      isDefault: n.isDefault,
      nets: n.nets,
      compositeMembers: n.compositeMembers,
    })),
    severities: aSettings.severities.map((x) => ({
      rule: x.rule,
      severity: x.severity,
      errorCode: x.errorCode,
    })),
    minClearance: BigInt(aSettings.minClearance),
    minTrackWidth: BigInt(aSettings.minTrackWidth),
    minViaDiameter: BigInt(aSettings.minViaDiameter),
    minThroughHole: BigInt(aSettings.minThroughHole),
    copperEdgeClearance: BigInt(aSettings.copperEdgeClearance),
    silkClearance: BigInt(aSettings.silkClearance),
    exclusions: aSettings.exclusions,
  };
}

/** A running or finished job. */
interface Job {
  id: string;
  kind: 'drc' | 'erc' | 'export';
  state: JobState;
  phase: string;
  progress: number;
  error: string;
  /** The collected result, once done. */
  result: unknown;
  startedAt: number;
  elapsed: number;
}

/** How a diagnostic crosses the wire. */
interface WireDiagnostic {
  errorCode: number;
  rule: string;
  severity: string;
  message: string;
  items: { value: string }[];
  position?: { x: bigint; y: bigint };
  layer: number;
}

const now = (): number => Date.now();

/**
 * `options_json` into the plot options a caller can set.
 *
 * JSON on the wire rather than a proto field per option, deliberately: a plot
 * option is a rendering choice that changes with KiCad, and a proto change for
 * each one would put a wire-format break behind every new checkbox. A malformed
 * blob is refused rather than half-applied.
 */
function parseExportOptions(aJson: string): SchematicExportOptions {
  if (!aJson) return {};

  let parsed: unknown;

  try {
    parsed = JSON.parse(aJson);
  } catch {
    throw new ConnectError('options_json is not valid JSON', Code.InvalidArgument);
  }

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ConnectError('options_json must be a JSON object', Code.InvalidArgument);
  }

  return parsed as SchematicExportOptions;
}

/**
 * The export kind as an enum member.
 *
 * The wire may carry the numeric value or the member's name: protojson accepts
 * the name, and a caller writing `"EXPORT_KIND_SVG"` by hand is doing the obvious
 * thing. Both are resolved here rather than in the switch, so the switch stays
 * about formats.
 */
function exportKindOf(aKind: ExportKind | string): ExportKind {
  if (typeof aKind === 'number') return aKind;

  const raw = String(aKind);

  // protoc-gen-es strips the enum's `EXPORT_KIND_` prefix from its member
  // names, so the wire may carry `"SVG"` or the proto spelling
  // `"EXPORT_KIND_SVG"`. Accept both, then the numeric form.
  const bare = raw.replace(/^EXPORT_KIND_/, '');
  const byName = (ExportKind as unknown as Record<string, number>)[bare];
  if (byName !== undefined) return byName as ExportKind;

  const numeric = Number(raw);
  return Number.isFinite(numeric) ? (numeric as ExportKind) : ExportKind.UNSPECIFIED;
}

/** The enum member's name without the prefix, for a phase line and an error. */
function exportKindName(aKind: ExportKind | string): string {
  return (ExportKind[exportKindOf(aKind)] ?? String(aKind)).toLowerCase();
}

/** The document a session holds, as the job registry names it. */
function sessionKind(s: Session): JOB_DOCUMENT_KIND {
  return s.schematic ? 'schematic' : s.footprint ? 'footprint' : s.symbol ? 'symbol' : 'board';
}

/** The wire form of one net's live electrical feedback. */
function liveFeedbackMessage(aFeedback: LiveFeedbackValue) {
  return {
    net: aFeedback.net,
    netclass: aFeedback.netclass,
    length: BigInt(aFeedback.length),
    delay: aFeedback.delay,
    viaCount: aFeedback.viaCount,
    ...(aFeedback.lengthMin !== undefined ? { lengthMin: BigInt(aFeedback.lengthMin) } : {}),
    ...(aFeedback.lengthMax !== undefined ? { lengthMax: BigInt(aFeedback.lengthMax) } : {}),
    deltaToTarget: BigInt(aFeedback.deltaToTarget),
    ...(aFeedback.targetLength !== undefined
      ? { targetLength: BigInt(aFeedback.targetLength) }
      : {}),
    skew: BigInt(aFeedback.skew),
    ...(aFeedback.skewMax !== undefined ? { skewMax: BigInt(aFeedback.skewMax) } : {}),
    ...(aFeedback.impedance !== undefined ? { impedance: aFeedback.impedance } : {}),
    ...(aFeedback.impedanceTarget !== undefined
      ? { impedanceTarget: aFeedback.impedanceTarget }
      : {}),
    ...(aFeedback.impedanceDelta !== undefined
      ? { impedanceDelta: aFeedback.impedanceDelta }
      : {}),
    violations: aFeedback.violations.map((violation) => ({
      kind: violation.kind,
      rule: violation.rule,
      ruleId: violation.ruleId,
      message: violation.message,
      severity: violation.severity,
      items: [...violation.items],
    })),
  };
}

export function createEngineService(store: SessionStore) {
  const jobs = new Map<string, Job>();

  /** Drop finished jobs older than this, so the map does not grow forever. */
  const JOB_TTL_MS = 10 * 60 * 1000;
  const reap = (): void => {
    const cutoff = now() - JOB_TTL_MS;
    for (const [id, j] of jobs) {
      if (j.state !== JobState.RUNNING && j.startedAt < cutoff) jobs.delete(id);
    }
  };

  const startJob = (kind: Job['kind']): Job => {
    reap();
    const job: Job = {
      id: randomUUID(),
      kind,
      state: JobState.RUNNING,
      phase: '',
      progress: -1,
      error: '',
      result: null,
      startedAt: now(),
      elapsed: 0,
    };
    jobs.set(job.id, job);
    return job;
  };

  const job = (id: string): Job => {
    const j = jobs.get(id);
    if (!j) throw new Error(`no such job: ${id}`);
    return j;
  };

  /** Run `work` off the request path and settle the job when it returns. */
  const runJob = <T>(j: Job, work: () => Promise<T> | T): void => {
    const t0 = now();
    void (async () => {
      try {
        j.result = await work();
        j.state = JobState.DONE;
        j.progress = 1;
      } catch (e) {
        j.state = JobState.FAILED;
        j.error = e instanceof Error ? e.message : String(e);
      } finally {
        j.elapsed = (now() - t0) / 1000;
      }
    })();
  };

  const impl: ServiceImpl<typeof EngineService> = {
    async openDocument(req) {
      const { session, notices, reused } = await store.open({
        kind: req.kind,
        fileName: req.fileName,
        text: req.text,
        projectText: req.projectText || undefined,
        rulesText: req.rulesText || undefined,
        contentHash: req.contentHash || undefined,
        sheetFiles: req.sheetFiles,
      });
      if (session.schematic) {
        const sch = summariseSchematic(session.schematic);
        return {
          session: session.id,
          notices,
          reused,
          summary: {
            kind: session.kind,
            fileName: session.fileName,
            sheetCount: sch.sheets,
            symbolCount: sch.items,
            footprintCount: 0,
            trackCount: 0,
            zoneCount: 0,
            netCount: 0,
            copperLayers: 0,
          },
        };
      }

      const sum = summarise(session);
      return {
        session: session.id,
        notices,
        reused,
        summary: {
          kind: session.kind,
          fileName: session.fileName,
          footprintCount: sum.footprintCount,
          trackCount: sum.trackCount,
          zoneCount: sum.zoneCount,
          netCount: sum.netCount,
          copperLayers: sum.copperLayers,
          sheetCount: 0,
          symbolCount: session.symbol ? session.symbol.symbols.size : 0,
        },
      };
    },

    async closeDocument(req) {
      store.close(req.session);
      return {};
    },

    async getDocument(req) {
      const s = store.get(req.session);
      return {
        text: documentText(s),
        modified: s.modified,
        version: BigInt(s.version),
      };
    },

    async getRegion(req) {
      const s = store.get(req.session);
      const box = req.region;
      if (!box?.origin || !box.size) {
        throw new ConnectError('GetRegion needs a region', Code.InvalidArgument);
      }

      const region = {
        x: Number(box.origin.x),
        y: Number(box.origin.y),
        w: Number(box.size.x),
        h: Number(box.size.y),
      };

      // A type filter, because the two callers want different things: a worker
      // that parses footprints standalone asks only for FOOTPRINT, and a client
      // drawing tracks wants everything but the footprint bodies it will never
      // look inside.
      const wanted = new Set((req.types ?? []).map((t) => t.toUpperCase()));
      const hits = itemsInRegion(s, region, req.intersecting).filter(
        ({ item }) => wanted.size === 0 || wanted.has(item.GetClass()),
      );

      // A cap, because a query over the whole board on a dense design returns
      // everything and the caller asked for a viewport. Saying "truncated" is
      // honest; silently returning 30 000 items is not.
      const MAX = 5000;
      const truncated = hits.length > MAX;

      const items = hits.slice(0, MAX).map(({ item, box: b }) => ({
        id: { value: item.m_Uuid },
        text: itemText(item, { omitZoneFill: req.omitZoneFill }),
        type: item.GetClass(),
        extent: {
          origin: { x: BigInt(b.GetX()), y: BigInt(b.GetY()) },
          size: { x: BigInt(b.GetWidth()), y: BigInt(b.GetHeight()) },
        },
      }));

      return { items, truncated };
    },

    async getSkeleton(req) {
      const s = store.get(req.session);
      if (s.kind !== 1 /* DOCUMENT_KIND_PCB */) {
        throw new ConnectError('GetSkeleton is PCB-only so far', Code.Unimplemented);
      }

      // Nets, with the code an edit needs and the pad count that says whether a
      // net is a rail or a signal. The text cannot carry them: a skeleton board
      // has no items, and nets come from pads.
      const padCounts = new Map<number, number>();
      for (const fp of s.board.Footprints()) {
        for (const pad of fp.Pads()) {
          const code = pad.GetNetCode();
          if (code > 0) padCounts.set(code, (padCounts.get(code) ?? 0) + 1);
        }
      }
      const nets = [...s.board.GetNetInfo()]
        .filter((n) => n.GetNetCode() > 0)
        .map((n) => ({
          code: n.GetNetCode(),
          name: n.GetNetname(),
          padCount: padCounts.get(n.GetNetCode()) ?? 0,
        }));

      return { text: skeletonText(s), version: BigInt(s.version), nets };
    },

    async getRatsnest(req) {
      const s = store.get(req.session);
      const box = req.region;
      if (!box?.origin || !box.size) {
        throw new ConnectError('GetRatsnest needs a region', Code.InvalidArgument);
      }

      const before = s.connectivityStamp;
      const lines = ratsnestInRegion(s, {
        x: Number(box.origin.x),
        y: Number(box.origin.y),
        w: Number(box.size.x),
        h: Number(box.size.y),
      });

      return {
        lines: lines.map((l) => ({
          start: { x: BigInt(l.x1), y: BigInt(l.y1) },
          end: { x: BigInt(l.x2), y: BigInt(l.y2) },
          netCode: l.netCode,
        })),
        // Told plainly, because it explains a first query that is slower than
        // the ones after it.
        rebuilt: s.connectivityStamp !== before || before === -1,
      };
    },

    async placeFootprints(req) {
      const s = store.get(req.session);
      const out = placeFootprints(
        s,
        req.items.map((i) => ({
          ref: i.ref,
          x: Number(i.at?.x ?? 0n),
          y: Number(i.at?.y ?? 0n),
          ...(i.rotation !== undefined ? { rot: i.rotation } : {}),
          ...(i.back !== undefined ? { side: i.back ? ('B' as const) : ('F' as const) } : {}),
        })),
      );
      s.version += out.applied;
      s.modified ||= out.applied > 0;
      return out;
    },

    async route(req) {
      const s = store.get(req.session);
      const out = routeBetween(
        s,
        { x: Number(req.from?.x ?? 0n), y: Number(req.from?.y ?? 0n) },
        { x: Number(req.to?.x ?? 0n), y: Number(req.to?.y ?? 0n) },
        req.layer,
        req.through.map((p) => ({ x: Number(p.x), y: Number(p.y) })),
        req.width === undefined ? undefined : Number(req.width),
      );
      s.version += out.applied;
      s.modified ||= out.applied > 0;
      return out;
    },

    async addZone(req) {
      const s = store.get(req.session);
      const out = addZone(s, {
        net: req.net,
        netName: req.netName,
        layer: req.layer,
        points: req.outline.map((p) => ({ x: Number(p.x), y: Number(p.y) })),
        ...(req.clearance !== undefined ? { clearance: Number(req.clearance) } : {}),
        ...(req.minThickness !== undefined ? { minThickness: Number(req.minThickness) } : {}),
        ...(req.priority !== undefined ? { priority: req.priority } : {}),
      });
      s.version += out.applied;
      s.modified ||= out.applied > 0;
      return out;
    },

    async fillZones(req) {
      const s = store.get(req.session);
      const out = fillZones(s);
      s.version += out.applied;
      s.modified ||= out.applied > 0;
      return out;
    },

    async updateFromNetlist(req) {
      const s = store.get(req.session);
      const out = updateFromNetlist(s.frame, s.board, req.netlistText, {
        dryRun: req.dryRun,
        replaceFootprints: req.replaceFootprints,
        deleteUnusedFootprints: req.deleteUnusedFootprints,
        updateFields: req.updateFields,
        lookupByTimestamp: req.lookupByTimestamp,
        footprints: req.footprints.map((f) => ({ ref: f.ref, text: f.text })),
      });
      if (!req.dryRun) {
        s.version += 1;
        s.modified = true;
      }
      return { ...out, version: BigInt(s.version) };
    },

    async queryItems(req) {
      const s = store.get(req.session);
      const region = req.region
        ? {
            x: Number(req.region.origin?.x ?? 0n),
            y: Number(req.region.origin?.y ?? 0n),
            w: Number(req.region.size?.x ?? 0n),
            h: Number(req.region.size?.y ?? 0n),
          }
        : null;

      const found = queryItems(s.board, {
        types: req.types,
        refs: req.refs,
        pads: req.pads,
        nets: req.nets,
        layers: req.layers,
        region,
        limit: req.limit,
      });

      return {
        total: found.total,
        items: found.items.map((i) => ({
          id: i.id,
          type: i.type,
          ref: i.ref,
          pad: i.pad,
          net: i.net,
          layer: i.layer,
          at: { x: BigInt(i.x), y: BigInt(i.y) },
          width: BigInt(i.width),
          drill: BigInt(i.drill),
          shape: i.shape,
          size: i.size,
        })),
      };
    },

    async getSettings(req) {
      return toWireSettings(readSettings(store.get(req.session).board));
    },

    async updateSettings(req) {
      const s = store.get(req.session);

      // A rule that cannot be set is a caller error, not a server fault: report
      // it as one rather than closing the connection with a 500.
      let out: ReturnType<typeof updateSettings>;
      try {
        out = updateSettings(
          s.board,
          {
            netclasses: req.netclasses.map((n) => ({
              name: n.name,
              ...(n.clearance === undefined ? {} : { clearance: Number(n.clearance) }),
              ...(n.trackWidth === undefined ? {} : { trackWidth: Number(n.trackWidth) }),
              ...(n.viaDiameter === undefined ? {} : { viaDiameter: Number(n.viaDiameter) }),
              ...(n.viaDrill === undefined ? {} : { viaDrill: Number(n.viaDrill) }),
              ...(n.diffPairWidth === undefined ? {} : { diffPairWidth: Number(n.diffPairWidth) }),
              ...(n.diffPairGap === undefined ? {} : { diffPairGap: Number(n.diffPairGap) }),
              nets: n.nets,
            })),
            severities: req.severities.map((x) => ({ rule: x.rule, severity: x.severity })),
            ...(req.minClearance === undefined ? {} : { minClearance: Number(req.minClearance) }),
            ...(req.minTrackWidth === undefined
              ? {}
              : { minTrackWidth: Number(req.minTrackWidth) }),
            ...(req.minViaDiameter === undefined
              ? {}
              : { minViaDiameter: Number(req.minViaDiameter) }),
            ...(req.minThroughHole === undefined
              ? {}
              : { minThroughHole: Number(req.minThroughHole) }),
            ...(req.copperEdgeClearance === undefined
              ? {}
              : { copperEdgeClearance: Number(req.copperEdgeClearance) }),
            ...(req.silkClearance === undefined
              ? {}
              : { silkClearance: Number(req.silkClearance) }),
            exclude: req.exclude,
            include: req.include,
            ...(req.copperLayers === undefined ? {} : { copperLayers: req.copperLayers }),
          },
          {
            text: s.rulesText,
            path: s.rulesText ? `${s.fileName}.kicad_dru` : '',
          },
        );
      } catch (e) {
        out = { applied: 0, errors: [e instanceof Error ? e.message : String(e)], notes: [] };
      }

      // Settings are not board items, but a caller that changed a rule wants to
      // know the engine kept it: the version bump says "this session moved".
      if (out.applied > 0) {
        s.version += 1;
        s.modified = true;
      }

      return { settings: toWireSettings(readSettings(s.board)), ...out };
    },

    async runJobset(req) {
      const s = store.get(req.session);
      const options = {
        fileName: req.fileName === '' ? undefined : req.fileName,
        only: req.only,
        dryRun: req.dryRun,
      };

      // A jobset may hold board jobs and schematic jobs. The session supplies
      // one document; `board_text`/`schematic_text` supply the other, and each
      // job runs against the one it needs (upstream opens the frame per job).
      const sessions = new Map<JOB_DOCUMENT_KIND, Session>([[sessionKind(s), s]]);
      const extra: Session[] = [];

      try {
        if (req.boardText !== '' && !sessions.has('board')) {
          const opened = await store.open({
            kind: 1,
            fileName: req.boardFileName || 'board.kicad_pcb',
            text: req.boardText,
            projectText: req.projectText || undefined,
          });
          sessions.set('board', opened.session);
          extra.push(opened.session);
        }

        if (req.schematicText !== '' && !sessions.has('schematic')) {
          const opened = await store.open({
            kind: 2,
            fileName: req.schematicFileName || 'schematic.kicad_sch',
            text: req.schematicText,
            projectText: req.projectText || undefined,
          });
          sessions.set('schematic', opened.session);
          extra.push(opened.session);
        }

        const run =
          sessions.size > 1
            ? runJobsetForSessions(sessions, req.text, options)
            : runJobsetForSession(s, req.text, options);

        return {
          destinations: run.destinations.map((destination) => ({
            ...destination,
            files: destination.files.map((file) => ({ name: file.name, bytes: file.bytes })),
          })),
          problems: run.problems,
        };
      } finally {
        for (const opened of extra) store.close(opened.id);
      }
    },

    async runJob(req) {
      const s = store.get(req.session);

      const job = JOB_REGISTRY.CreateInstance(req.type);
      if (!job) {
        throw new ConnectError(`no job of type "${req.type}" is ported`, Code.InvalidArgument);
      }

      const needed = JOB_REGISTRY.GetDocumentKind(req.type);
      const kind = s.schematic ? 'schematic' : s.footprint ? 'footprint' : s.symbol ? 'symbol' : 'board';

      if (needed && needed !== 'none' && needed !== kind) {
        return {
          ok: false,
          messages: [`this job needs a ${needed} document; this run is against a ${kind}`],
          files: [],
        };
      }

      let settings: Record<string, unknown> = {};
      if (req.settingsJson !== '') {
        try {
          settings = JSON.parse(req.settingsJson) as Record<string, unknown>;
        } catch {
          throw new ConnectError('settings_json is not JSON', Code.InvalidArgument);
        }
      }

      job.FromJson(settings);
      job.ClearExistingOutputs();

      const executor = executorsForSession(s).get(job.GetType());
      if (!executor) {
        return { ok: false, messages: [`nothing can run a "${job.GetType()}" job yet`], files: [] };
      }

      const ran = executor(job);

      return {
        ok: ran.ok,
        messages: [...(ran.messages ?? [])],
        files: job.GetOutputs().map((output) => ({
          name: output.path,
          bytes: output.bytes ?? new Uint8Array(0),
        })),
      };
    },

    async getConstraintReport(req) {
      const s = store.get(req.session);
      const text =
        req.text !== ''
          ? req.text
          : serialiseConstraintSet(s.constraintSet ?? { version: 1, rules: [] });
      const report = constraintReport(s, text);

      return {
        rows: report.rows.map((row) => ({
          net: row.net,
          netclass: row.netclass,
          valuesJson: JSON.stringify(row.values),
          sourcesJson: JSON.stringify(row.sources),
        })),
        problems: report.problems,
        warnings: report.warnings,
      };
    },

    async applyConstraints(req) {
      const s = store.get(req.session);

      if (req.text.trim() === '') {
        clearConstraintSet(s);
        return { ok: true, problems: [], warnings: [], drcText: '' };
      }

      const result = applyConstraintSet(s, req.text);
      return {
        ok: result.ok,
        problems: result.problems,
        warnings: result.warnings,
        drcText: result.drcText,
      };
    },

    async startDrag(req) {
      const s = store.get(req.session);
      const result = startDrag(s, { x: Number(req.from?.x ?? 0n), y: Number(req.from?.y ?? 0n) }, req.layer);

      return {
        ok: result.ok,
        reason: result.reason,
        net: result.net,
        ...(result.feedback ? { feedback: liveFeedbackMessage(result.feedback) } : {}),
      };
    },

    async dragTo(req) {
      const s = store.get(req.session);
      const result = dragTo(s, { x: Number(req.to?.x ?? 0n), y: Number(req.to?.y ?? 0n) });

      return {
        ok: result.ok,
        colliding: result.colliding,
        ...(result.feedback ? { feedback: liveFeedbackMessage(result.feedback) } : {}),
      };
    },

    async finishDrag(req) {
      const s = store.get(req.session);
      const result = finishDrag(s, req.commit);

      if (result.applied > 0) {
        s.version += 1;
        s.modified = true;
      }

      return {
        ok: result.ok,
        applied: result.applied,
        ...(result.feedback ? { feedback: liveFeedbackMessage(result.feedback) } : {}),
        drift: BigInt(result.drift),
      };
    },

    async saveSchematic(req) {
      const s = store.get(req.session);
      if (!s.schematic) {
        throw new ConnectError('this session is a board, not a schematic', Code.FailedPrecondition);
      }
      const sheets = serializeSchematicSession(s.schematic);
      s.modified = false;
      return { text: schematicText(s.schematic), sheets: [...sheets.keys()] };
    },

    async editSchematic(req) {
      const s = store.get(req.session);
      if (!s.schematic) {
        throw new ConnectError('this session is a board, not a schematic', Code.FailedPrecondition);
      }
      const r = await editSchematic(s.schematic, req.zsch);
      if (r.applied > 0) {
        s.version += 1;
        s.modified = true;
      }
      return { applied: r.applied, errors: r.errors, hints: r.hints ?? [] };
    },

    async undoSchematic(req) {
      const s = store.get(req.session);
      if (!s.schematic) {
        throw new ConnectError('this session is a board, not a schematic', Code.FailedPrecondition);
      }
      const ok = undoSchematic(s.schematic);
      if (ok) {
        s.version += 1;
        s.modified = true;
      }
      return { applied: ok, depth: schematicUndoDepth(s.schematic) };
    },

    async redoSchematic(req) {
      const s = store.get(req.session);
      if (!s.schematic) {
        throw new ConnectError('this session is a board, not a schematic', Code.FailedPrecondition);
      }
      const ok = redoSchematic(s.schematic);
      if (ok) {
        s.version += 1;
        s.modified = true;
      }
      return { applied: ok, depth: schematicUndoDepth(s.schematic) };
    },

    async export(req) {
      const s = store.get(req.session);
      const board = requireBoard(s);

      // All false means "everything this engine writes", so a bare call gets a
      // fabrication set rather than nothing.
      //
      // STEP is excluded from that set on purpose. It is the only output that
      // loads the OpenCASCADE kernel and takes seconds, so a caller has to ask
      // for it by name -- a bare `Export` should stay cheap.
      const all = !req.gerbers && !req.drill && !req.position && !req.vrml && !req.step && !req.svg;

      const files: { name: string; bytes: Uint8Array }[] = [];
      const unavailable: string[] = [];

      if (all || req.gerbers) files.push(...exportGerbers(s));
      if (all || req.drill) files.push(...exportDrill(s));
      if (all || req.position) files.push(...exportPosition(s));
      if (req.vrml) files.push(...exportVrml(s));
      if (req.svg) files.push(...exportSvg(s));

      if (req.step) {
        const step = await exportStep(s, {
          fuseShapes: req.stepFuse,
          boardOnly: req.stepBoardOnly,
        });
        files.push(...step.files);
      }

      void board;
      return { files, unavailable };
    },

    async hitTest() {
      throw new ConnectError('HitTest is not implemented yet', Code.Unimplemented);
    },

    async applyEdits(req) {
      const s = store.get(req.session);
      if (req.baseVersion !== 0n && Number(req.baseVersion) !== s.version) {
        // A stale write is an ordinary outcome of two clients editing, not a
        // server fault: the caller pulls and reconciles. `failed_precondition`
        // is what tells it so, where `internal` would say "the server broke".
        throw new ConnectError(
          `stale: client is at ${req.baseVersion}, server at ${s.version}`,
          Code.FailedPrecondition,
        );
      }

      const commit = new BOARD_COMMIT(s.frame);
      const upserted: { id: { value: string }; text: string; type: string }[] = [];
      const removed: { value: string }[] = [];
      const notices: string[] = [];

      for (const op of req.operations) {
        const which = op.op.case;
        if (which === 'move' && op.op.value) {
          for (const ref of op.op.value.items) {
            const item = findItem(s, ref.value);
            if (!item) {
              notices.push(`move: no item ${ref.value}`);
              continue;
            }
            commit.Modify(item);
            (item as unknown as { Move: (d: { x: number; y: number }) => void }).Move({
              x: Number(op.op.value.delta?.x ?? 0n),
              y: Number(op.op.value.delta?.y ?? 0n),
            });
            upserted.push({ id: { value: ref.value }, text: itemText(item), type: 'item' });
          }
        } else if (which === 'delete' && op.op.value) {
          for (const ref of op.op.value.items) {
            const item = findItem(s, ref.value);
            if (!item) continue;
            commit.Remove(item);
            removed.push({ value: ref.value });
          }
        } else if (which === 'addTrack' && op.op.value) {
          const t = new PCB_TRACK(s.board);
          t.SetNetCode(wantedNetCode(s.board, op.op.value.net), true);
          t.SetStart({
            x: Number(op.op.value.start?.x ?? 0n),
            y: Number(op.op.value.start?.y ?? 0n),
          });
          t.SetEnd({
            x: Number(op.op.value.end?.x ?? 0n),
            y: Number(op.op.value.end?.y ?? 0n),
          });
          t.SetWidth(Number(op.op.value.width));
          t.SetLayer(Number(op.op.value.layer) as PCB_LAYER_ID);
          commit.Add(t);
          upserted.push({ id: { value: t.m_Uuid }, text: itemText(t), type: 'track' });
        } else if (which === 'addVia' && op.op.value) {
          const v = new PCB_VIA(s.board);
          v.SetNetCode(wantedNetCode(s.board, op.op.value.net), true);
          v.SetPosition({
            x: Number(op.op.value.at?.x ?? 0n),
            y: Number(op.op.value.at?.y ?? 0n),
          });
          v.SetWidth(Number(op.op.value.diameter));
          v.SetDrill(Number(op.op.value.drill));
          v.SetLayerPair(
            Number(op.op.value.fromLayer) as PCB_LAYER_ID,
            Number(op.op.value.toLayer) as PCB_LAYER_ID,
          );
          commit.Add(v);
          upserted.push({ id: { value: v.m_Uuid }, text: itemText(v), type: 'via' });
        } else if (which) {
          notices.push(`${which}: not implemented on the server yet`);
        }
      }

      commit.Push(req.label || 'Server edit');
      s.version += 1;
      s.modified = true;

      return { version: BigInt(s.version), upserted, removed, notices };
    },

    async undo(req) {
      const s = store.get(req.session);
      if (s.frame.GetUndoCommandCount() === 0) {
        return { version: BigInt(s.version), applied: false };
      }
      s.frame.RestoreCopyFromUndoList();
      s.version += 1;
      s.modified = true;
      return { version: BigInt(s.version), applied: true };
    },

    async redo(req) {
      const s = store.get(req.session);
      if (s.frame.GetRedoCommandCount() === 0) {
        return { version: BigInt(s.version), applied: false };
      }
      s.frame.RestoreCopyFromRedoList();
      s.version += 1;
      s.modified = true;
      return { version: BigInt(s.version), applied: true };
    },

    async saveDocument(req) {
      const s = store.get(req.session);
      s.modified = false;

      // A board is half a KiCad project: the netclasses, the DRC severities and
      // the exclusions live in the `.kicad_pro`. Handing back only the board
      // would drop every rule the caller just set.
      const projectText = s.schematic ? '' : projectTextFor(s.board, s.projectText);
      return {
        text: documentText(s),
        version: BigInt(s.version),
        projectText: projectText ?? '',
      };
    },

    async startDrc(req) {
      const s = store.get(req.session);
      const j = startJob('drc');
      j.phase = 'Running DRC';

      // `runDrcJob` is the proven headless path: it builds its own DRC_ENGINE,
      // initialises it with the custom rules, attaches the drawing sheet the
      // misc provider needs, and reports violations as it finds them. Doing
      // this by hand against the board's own engine produced zero diagnostics
      // in 0.1 s -- the engine was never initialised. Reusing the runner is
      // both correct and the same code the browser worker runs.
      const violations: WireDiagnostic[] = [];
      const rulesText = effectiveRulesText(s);
      runJob(j, async () => {
        await runDrcJob(
          {
            boardText: documentText(s),
            boardPath: s.fileName,
            boardUuid: s.board.m_Uuid,
            projectText: projectTextFor(s.board, s.projectText),
            rulesText,
            rulesPath: rulesText ? `${s.fileName}.kicad_dru` : '',
            netlistText: null,
            units: 'mm',
            reportAllTrackErrors: true,
            testFootprints: false,
          },
          {
            onPhase: (m) => {
              j.phase = m;
            },
            onProgress: (v) => {
              j.progress = v;
            },
            onViolation: (v) => {
              violations.push({
                // The client builds its marker from `errorCode`; 0 produces no
                // marker at all, so this is what makes a violation visible.
                errorCode: v.errorCode,
                rule: v.ruleName ?? '',
                severity: v.severity,
                message: v.errorMessage,
                exclusionKey: v.exclusionKey,
                items: v.ids.map((id) => ({ value: id })),
                position: { x: BigInt(v.pos.x), y: BigInt(v.pos.y) },
                layer: v.layer,
              });
            },
            isCancelled: () => j.state === JobState.CANCELLED,
          },
        );
        return violations;
      });
      return { job: j.id };
    },

    async getDrcStatus(req) {
      const j = job(req.job);
      return {
        job: j.id,
        state: j.state,
        progress: j.progress,
        phase: j.phase,
        error: j.error,
      };
    },

    async getDrcResult(req) {
      const j = job(req.job);
      if (j.state !== JobState.DONE) throw new Error(`job ${j.id} is not done`);
      return {
        diagnostics: (j.result as WireDiagnostic[]) ?? [],
        elapsedSeconds: j.elapsed,
      };
    },

    async startErc(req) {
      const s = store.get(req.session);
      if (!s.schematic) {
        throw new ConnectError('ERC needs a schematic session', Code.FailedPrecondition);
      }

      const j = startJob('erc');
      j.phase = 'Running ERC';

      runJob(j, () => {
        const findings = runErc(s.schematic!);
        return findings.map((f) => ({
          errorCode: 0,
          rule: f.code,
          severity: f.severity,
          message: f.message,
          items: f.items.map((value) => ({ value })),
          position: { x: 0n, y: 0n },
          layer: 0,
        }));
      });

      return { job: j.id };
    },

    async getErcStatus(req) {
      const j = job(req.job);
      return { job: j.id, state: j.state, progress: j.progress, phase: j.phase, error: j.error };
    },

    async getErcResult(req) {
      const j = job(req.job);
      if (j.state !== JobState.DONE) throw new Error(`job ${j.id} is not done`);
      return { diagnostics: (j.result as WireDiagnostic[]) ?? [], elapsedSeconds: j.elapsed };
    },

    async startExport(req) {
      const s = store.get(req.session);

      // The schematic formats are the ones this RPC exists for; a board's
      // outputs are all synchronous and already served by `Export`, so asking
      // for a sheet's SVG on a board session is a caller error, not a bug.
      if (!s.schematic) {
        throw new ConnectError(
          'StartExport serves the schematic formats (BOM, netlist, SVG, PDF); ' +
            'a board exports through Export',
          Code.FailedPrecondition,
        );
      }

      const opts = parseExportOptions(req.optionsJson);
      const kind = exportKindOf(req.kind);

      const j = startJob('export');
      j.phase = `Exporting ${exportKindName(kind)}`;

      runJob(j, () => {
        const session = s.schematic!;

        switch (kind) {
          case ExportKind.SVG:
            return schematicSvgOutput(session, opts);
          case ExportKind.PDF:
            return schematicPdfOutput(session, opts);
          case ExportKind.NETLIST:
            return schematicNetlistOutput(session);
          case ExportKind.BOM:
            return schematicBomOutput(session, opts);
          default:
            // The enum carries kinds this server does not serve (Gerbers, drill,
            // STEP) because they are board outputs; naming the ones that do work
            // is more useful than "unsupported".
            throw new Error(
              `${exportKindName(kind)} is not a schematic export; ` +
                'this server writes schematic SVG, PDF, netlist and BOM',
            );
        }
      });

      return { job: j.id };
    },
    async getExportStatus(req) {
      const j = job(req.job);
      return { job: j.id, state: j.state, progress: j.progress, phase: j.phase, error: j.error };
    },
    async getExportResult(req) {
      const j = job(req.job);
      if (j.state !== JobState.DONE) throw new Error(`job ${j.id} is not done`);

      const result = j.result as {
        files: { name: string; bytes: Uint8Array }[];
        notices: { severity: string; message: string }[];
      } | null;

      return {
        files: (result?.files ?? []).map((f) => ({ name: f.name, content: f.bytes })),
        elapsedSeconds: j.elapsed,
      };
    },

    async cancelJob(req) {
      const j = job(req.job);
      if (j.state === JobState.RUNNING) {
        // A synchronous engine run cannot be interrupted from another task;
        // marking it cancelled stops the client waiting, which is what cancel
        // can honestly promise here.
        j.state = JobState.CANCELLED;
      }
      return {};
    },
  };

  return impl;
}
