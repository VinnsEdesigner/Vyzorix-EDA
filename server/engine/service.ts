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
import { JobState } from '@vyzorix/designer/src/gen/vyzorix/engine/v1/engine_pb.js';
import { runDrcJob } from '@vyzorix/pcbnew/browser/drc_job.js';
import {
  documentText,
  findItem,
  itemText,
  itemsInRegion,
  skeletonText,
  ratsnestInRegion,
  SessionStore,
  summarise,
  requireBoard,
  BOARD_COMMIT,
  PCB_LAYER_ID,
  PCB_TRACK,
  PCB_VIA,
  type Session,
} from './sessions.js';
import { addZone, fillZones, placeFootprints, routeBetween } from './edits.js';
import { exportDrill, exportGerbers, exportPosition, exportVrml } from './exporters.js';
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
          symbolCount: 0,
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
      return { text: skeletonText(s), version: BigInt(s.version) };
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
      const all = !req.gerbers && !req.drill && !req.position && !req.vrml;

      const files: { name: string; bytes: Uint8Array }[] = [];
      const unavailable: string[] = [];

      if (all || req.gerbers) files.push(...exportGerbers(s));
      if (all || req.drill) files.push(...exportDrill(s));
      if (all || req.position) files.push(...exportPosition(s));
      if (req.vrml) files.push(...exportVrml(s));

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
      return { text: documentText(s), version: BigInt(s.version) };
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
      runJob(j, async () => {
        await runDrcJob(
          {
            boardText: documentText(s),
            boardPath: s.fileName,
            boardUuid: s.board.m_Uuid,
            projectText: s.projectText,
            rulesText: s.rulesText,
            rulesPath: s.rulesText ? `${s.fileName}.kicad_dru` : '',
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
                severity: 'error',
                message: v.errorMessage,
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

    async startExport() {
      throw new ConnectError('Export is not implemented on the server yet', Code.Unimplemented);
    },
    async getExportStatus() {
      throw new ConnectError('Export is not implemented on the server yet', Code.Unimplemented);
    },
    async getExportResult() {
      throw new ConnectError('Export is not implemented on the server yet', Code.Unimplemented);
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
