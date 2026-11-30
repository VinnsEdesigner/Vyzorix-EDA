// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * JOB_REGISTRY (`common/jobs/job_registry.h/.cpp`): job type name → a job that
 * can be built from a jobset's `settings` object.
 *
 * Upstream registers each type from a `REGISTER_JOB` macro in the job's own
 * translation unit, which is a static initialiser. TypeScript has none, so
 * registration is an explicit call: `registerBuiltInJobs()` is idempotent and
 * `createJob()` calls it, which keeps the property that matters — a new job
 * type is one entry next to the type, not a list somewhere else that drifts.
 *
 * An unknown type is **null**, not a throw: a jobset written by a newer KiCad
 * must still open, and the runner reports the type it could not run rather than
 * refusing the file.
 */
import type { JOB } from './job.js';
import { JOB_EXPORT_PCB_DRILL } from './job_export_pcb_drill.js';
import { JOB_EXPORT_PCB_GERBER } from './job_export_pcb_gerber.js';
import { JOB_EXPORT_PCB_GERBERS } from './job_export_pcb_gerbers.js';
import { JOB_EXPORT_PCB_3D } from './job_export_pcb_3d.js';
import { JOB_EXPORT_PCB_DXF } from './job_export_pcb_dxf.js';
import { JOB_EXPORT_PCB_GENCAD } from './job_export_pcb_gencad.js';
import { JOB_EXPORT_PCB_HPGL } from './job_export_pcb_hpgl.js';
import { JOB_EXPORT_PCB_IPC2581 } from './job_export_pcb_ipc2581.js';
import { JOB_EXPORT_PCB_IPCD356 } from './job_export_pcb_ipcd356.js';
import { JOB_EXPORT_PCB_ODB } from './job_export_pcb_odb.js';
import { JOB_EXPORT_PCB_PDF } from './job_export_pcb_pdf.js';
import { JOB_EXPORT_PCB_POS } from './job_export_pcb_pos.js';
import { JOB_EXPORT_PCB_PS } from './job_export_pcb_ps.js';
import { JOB_EXPORT_PCB_STATS } from './job_export_pcb_stats.js';
import { JOB_EXPORT_PCB_SVG } from './job_export_pcb_svg.js';

type JobFactory = () => JOB;

export class JOB_REGISTRY {
  private static readonly factories = new Map<string, JobFactory>();
  private static builtInsRegistered = false;

  /** `JOB_REGISTRY::Register` — a type name and how to build it. */
  static Register(aType: string, aFactory: JobFactory): void {
    JOB_REGISTRY.factories.set(aType, aFactory);
  }

  /** `JOB_REGISTRY::CreateInstance<JOB>`: null when the type is not one we know. */
  static CreateInstance(aType: string): JOB | null {
    JOB_REGISTRY.registerBuiltIns();
    const factory = JOB_REGISTRY.factories.get(aType);
    return factory ? factory() : null;
  }

  /** Every type this build can build, sorted — for a report a person reads. */
  static GetKnownTypes(): string[] {
    JOB_REGISTRY.registerBuiltIns();
    return [...JOB_REGISTRY.factories.keys()].sort();
  }

  /**
   * The types this build registers, mirroring the `REGISTER_JOB` calls at the
   * bottom of each upstream job file. One line per job that is ported; a type
   * that is not here is one nobody has ported, and the runner says so by name.
   */
  private static registerBuiltIns(): void {
    if (JOB_REGISTRY.builtInsRegistered) return;
    JOB_REGISTRY.builtInsRegistered = true;

    // `REGISTER_JOB( pcb_export_pos, _( "PCB: Export Position Data" ), ... )`
    JOB_REGISTRY.Register('pos', () => new JOB_EXPORT_PCB_POS());
    // `REGISTER_JOB( pcb_export_gerbers, _( "PCB: Export Gerbers" ), ... )`
    JOB_REGISTRY.Register('gerbers', () => new JOB_EXPORT_PCB_GERBERS());
    // `REGISTER_JOB( pcb_export_gerber, … )` — one layer's Gerber
    JOB_REGISTRY.Register('gerber', () => new JOB_EXPORT_PCB_GERBER());
    // `REGISTER_JOB( pcb_export_drill, _( "PCB: Export Drill" ), ... )`
    JOB_REGISTRY.Register('drill', () => new JOB_EXPORT_PCB_DRILL());
    // `REGISTER_JOB( pcb_export_svg, _( "PCB: Export SVG" ), ... )`
    JOB_REGISTRY.Register('svg', () => new JOB_EXPORT_PCB_SVG());
    // `REGISTER_JOB( pcb_export_stats, _( "PCB: Export Board Statistics" ), ... )`
    JOB_REGISTRY.Register('stats', () => new JOB_EXPORT_PCB_STATS());
    // The rest of the board's export jobs, each one `REGISTER_JOB` upstream.
    JOB_REGISTRY.Register('pdf', () => new JOB_EXPORT_PCB_PDF());
    JOB_REGISTRY.Register('ps', () => new JOB_EXPORT_PCB_PS());
    JOB_REGISTRY.Register('dxf', () => new JOB_EXPORT_PCB_DXF());
    JOB_REGISTRY.Register('hpgl', () => new JOB_EXPORT_PCB_HPGL());
    JOB_REGISTRY.Register('gencad', () => new JOB_EXPORT_PCB_GENCAD());
    JOB_REGISTRY.Register('ipcd356', () => new JOB_EXPORT_PCB_IPCD356());
    JOB_REGISTRY.Register('ipc2581', () => new JOB_EXPORT_PCB_IPC2581());
    JOB_REGISTRY.Register('odb', () => new JOB_EXPORT_PCB_ODB());
    JOB_REGISTRY.Register('3d', () => new JOB_EXPORT_PCB_3D());
  }
}
