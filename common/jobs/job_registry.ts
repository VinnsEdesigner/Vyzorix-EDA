// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * JOB_REGISTRY (`common/jobs/job_registry.h/.cpp`): job type name → a job that
 * can be built from a jobset's `settings` object.
 *
 * ### The name in the file is the registry name
 *
 * A `.kicad_jobset` stores the **`REGISTER_JOB` name** (`pcb_export_pos`,
 * `sch_export_bom`), not the job's own `GetType()` (`pos`, `bom`). The two are
 * different strings and both matter: the file and `JOB_REGISTRY::CreateInstance`
 * use the registry name, while `JOB_DISPATCHER::RunJob` keys its handlers on
 * `GetType()` (`job_dispatcher.cpp:52-70`). Reading the pinned source's own
 * jobsets (`qa/data/pcbnew/issue24474/common.kicad_jobset`) is what settles it:
 * every `"type"` there is a registry name.
 *
 * ### The document a job needs
 *
 * Upstream routes a job to a kiface by `JOB_REGISTRY::GetKifaceType` — `FACE_PCB`
 * for a board, `FACE_SCH` for a schematic — and that is how a batch opens the
 * right document for each job. Here the same fact is `documentKind`, so the
 * runner can say "this job needs a schematic" instead of "not ported".
 *
 * ### Not every job class is a jobset type
 *
 * `REGISTER_JOB` is what makes a type appear in the jobset panel
 * (`panel_jobset.cpp:740-780`). The footprint and symbol export jobs
 * (`job_fp_export_svg`, `job_fp_upgrade`, `job_sym_export_svg`, …) have no
 * `REGISTER_JOB` at tag 10.0.6 — they are `kicad-cli` commands that build their
 * job directly — so they cannot appear in a jobset and are deliberately absent
 * here. The same is true of `pcb_export_gerber` (one layer's Gerber): only the
 * plural `pcb_export_gerbers` is registered.
 */
import type { JOB } from './job.js';
import { JOB_EXPORT_PCB_DRILL } from './job_export_pcb_drill.js';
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
import { JOB_EXPORT_SCH_BOM } from './job_export_sch_bom.js';
import { JOB_EXPORT_SCH_NETLIST } from './job_export_sch_netlist.js';
import {
  JOB_EXPORT_SCH_PLOT_DXF,
  JOB_EXPORT_SCH_PLOT_HPGL,
  JOB_EXPORT_SCH_PLOT_PDF,
  JOB_EXPORT_SCH_PLOT_PS,
  JOB_EXPORT_SCH_PLOT_SVG,
} from './job_export_sch_plot.js';
import { JOB_SCH_ERC } from './job_sch_erc.js';
import { JOB_FP_EXPORT_SVG } from './job_fp_export_svg.js';
import { JOB_FP_UPGRADE } from './job_fp_upgrade.js';
import { JOB_SYM_EXPORT_SVG } from './job_sym_export_svg.js';
import { JOB_SYM_UPGRADE } from './job_sym_upgrade.js';
import { JOB_SCH_UPGRADE } from './job_sch_upgrade.js';
import { JOB_EXPORT_SCH_PYTHONBOM } from './job_export_sch_pythonbom.js';

/** `KIWAY::FACE_T`, as far as a job needs it: which document it runs on. */
export type JOB_DOCUMENT_KIND = 'board' | 'schematic' | 'footprint' | 'symbol' | 'none';

/** `JOB_REGISTRY_ENTRY`. */
export interface JOB_REGISTRY_ENTRY {
  factory: () => JOB;
  /** The document a job of this type needs; `none` for the special jobs. */
  documentKind: JOB_DOCUMENT_KIND;
  /** The `_HKI` title the jobset panel shows. */
  title: string;
  /** `REGISTER_DEPRECATED_JOB`: hidden from the add list, still loadable. */
  deprecated: boolean;
  /**
   * A `kicad-cli` command with no `REGISTER_JOB` at tag 10.0.6. It can be run
   * by name, but it is **not** a jobset type: KiCad's jobset panel never lists
   * it, so a `.kicad_jobset` cannot hold one, and the runner refuses it.
   */
  cliOnly: boolean;
}

export class JOB_REGISTRY {
  private static readonly entries = new Map<string, JOB_REGISTRY_ENTRY>();
  private static builtInsRegistered = false;

  /** `JOB_REGISTRY::Add` — a registry name and how to build it. */
  static Add(aName: string, aEntry: JOB_REGISTRY_ENTRY): boolean {
    if (JOB_REGISTRY.entries.has(aName)) return false;
    JOB_REGISTRY.entries.set(aName, aEntry);
    return true;
  }

  /** `REGISTER_JOB` shorthand for a non-deprecated entry. */
  static Register(
    aName: string,
    aDocumentKind: JOB_DOCUMENT_KIND,
    aTitle: string,
    aFactory: () => JOB,
  ): void {
    JOB_REGISTRY.Add(aName, {
      factory: aFactory,
      documentKind: aDocumentKind,
      title: aTitle,
      deprecated: false,
      cliOnly: false,
    });
  }

  /**
   * A `kicad-cli` command's job class: buildable by name, never a jobset type.
   * Its title is the command's own `add_description` string, since there is no
   * `_HKI` `REGISTER_JOB` title to take.
   */
  static RegisterCli(
    aName: string,
    aDocumentKind: JOB_DOCUMENT_KIND,
    aTitle: string,
    aFactory: () => JOB,
  ): void {
    JOB_REGISTRY.Add(aName, {
      factory: aFactory,
      documentKind: aDocumentKind,
      title: aTitle,
      deprecated: false,
      cliOnly: true,
    });
  }

  /** `JOB_REGISTRY::CreateInstance<JOB>`: null when the type is not one we know. */
  static CreateInstance(aType: string): JOB | null {
    JOB_REGISTRY.registerBuiltIns();
    const entry = JOB_REGISTRY.entries.get(aType);
    return entry ? entry.factory() : null;
  }

  /** The `KIWAY::FACE_T` equivalent: which document a type runs on. */
  static GetDocumentKind(aType: string): JOB_DOCUMENT_KIND | undefined {
    JOB_REGISTRY.registerBuiltIns();
    return JOB_REGISTRY.entries.get(aType)?.documentKind;
  }

  /** `JOB_REGISTRY_ENTRY::title`. */
  static GetTitle(aType: string): string | undefined {
    JOB_REGISTRY.registerBuiltIns();
    return JOB_REGISTRY.entries.get(aType)?.title;
  }

  /** `JOB_REGISTRY_ENTRY::deprecated`. */
  static IsDeprecated(aType: string): boolean {
    JOB_REGISTRY.registerBuiltIns();
    return JOB_REGISTRY.entries.get(aType)?.deprecated ?? false;
  }

  /** Whether a type is a `kicad-cli` command rather than a jobset entry. */
  static IsCliOnly(aType: string): boolean {
    JOB_REGISTRY.registerBuiltIns();
    return JOB_REGISTRY.entries.get(aType)?.cliOnly ?? false;
  }

  /** The jobset panel's list: every registered, non-deprecated, non-CLI type. */
  static GetJobsetTypes(): string[] {
    JOB_REGISTRY.registerBuiltIns();
    return [...JOB_REGISTRY.entries]
      .filter(([, entry]) => !entry.deprecated && !entry.cliOnly)
      .map(([name]) => name)
      .sort();
  }

  /** Every registered type, sorted — the jobset panel's list, deprecated included. */
  static GetKnownTypes(): string[] {
    JOB_REGISTRY.registerBuiltIns();
    return [...JOB_REGISTRY.entries.keys()].sort();
  }

  /**
   * The types this build registers, mirroring the `REGISTER_JOB` calls at the
   * bottom of each upstream job file. One line per job that is ported; a type
   * that is not here is one nobody has ported, and the runner says so by name.
   */
  private static registerBuiltIns(): void {
    if (JOB_REGISTRY.builtInsRegistered) return;
    JOB_REGISTRY.builtInsRegistered = true;

    // The board's export jobs, each `REGISTER_JOB( … , KIWAY::FACE_PCB, … )`.
    JOB_REGISTRY.Register('pcb_export_pos', 'board', 'PCB: Export Position Data', () => new JOB_EXPORT_PCB_POS());
    JOB_REGISTRY.Register('pcb_export_gerbers', 'board', 'PCB: Export Gerbers', () => new JOB_EXPORT_PCB_GERBERS());
    JOB_REGISTRY.Register('pcb_export_drill', 'board', 'PCB: Export Drill Data', () => new JOB_EXPORT_PCB_DRILL());
    JOB_REGISTRY.Register('pcb_export_svg', 'board', 'PCB: Export SVG', () => new JOB_EXPORT_PCB_SVG());
    JOB_REGISTRY.Register('pcb_export_stats', 'board', 'PCB: Export Board Statistics', () => new JOB_EXPORT_PCB_STATS());
    JOB_REGISTRY.Register('pcb_export_pdf', 'board', 'PCB: Export PDF', () => new JOB_EXPORT_PCB_PDF());
    JOB_REGISTRY.Register('pcb_export_ps', 'board', 'PCB: Export Postscript', () => new JOB_EXPORT_PCB_PS());
    JOB_REGISTRY.Register('pcb_export_dxf', 'board', 'PCB: Export DXF', () => new JOB_EXPORT_PCB_DXF());
    JOB_REGISTRY.Register('pcb_export_hpgl', 'board', 'PCB: Export HPGL', () => new JOB_EXPORT_PCB_HPGL());
    JOB_REGISTRY.Register('pcb_export_gencad', 'board', 'PCB: Export GenCAD', () => new JOB_EXPORT_PCB_GENCAD());
    JOB_REGISTRY.Register('pcb_export_ipcd356', 'board', 'PCB: Export IPC-D-356', () => new JOB_EXPORT_PCB_IPCD356());
    JOB_REGISTRY.Register('pcb_export_ipc2581', 'board', 'PCB: Export IPC-2581', () => new JOB_EXPORT_PCB_IPC2581());
    JOB_REGISTRY.Register('pcb_export_odb', 'board', 'PCB: Export ODB++', () => new JOB_EXPORT_PCB_ODB());
    JOB_REGISTRY.Register('pcb_export_3d', 'board', 'PCB: Export 3D Model', () => new JOB_EXPORT_PCB_3D());

    // The schematic's jobs, each `REGISTER_JOB( … , KIWAY::FACE_SCH, … )`.
    JOB_REGISTRY.Register('sch_export_bom', 'schematic', 'Schematic: Generate Bill of Materials', () => new JOB_EXPORT_SCH_BOM());
    JOB_REGISTRY.Register('sch_export_netlist', 'schematic', 'Schematic: Export Netlist', () => new JOB_EXPORT_SCH_NETLIST());
    JOB_REGISTRY.Register('sch_export_plot_pdf', 'schematic', 'Schematic: Export PDF', () => new JOB_EXPORT_SCH_PLOT_PDF());
    JOB_REGISTRY.Register('sch_export_plot_svg', 'schematic', 'Schematic: Export SVG', () => new JOB_EXPORT_SCH_PLOT_SVG());
    JOB_REGISTRY.Register('sch_export_plot_ps', 'schematic', 'Schematic: Export Postscript', () => new JOB_EXPORT_SCH_PLOT_PS());
    JOB_REGISTRY.Register('sch_export_plot_dxf', 'schematic', 'Schematic: Export DXF', () => new JOB_EXPORT_SCH_PLOT_DXF());
    JOB_REGISTRY.Add('sch_export_plot_hpgl', {
      factory: () => new JOB_EXPORT_SCH_PLOT_HPGL(),
      documentKind: 'schematic',
      title: 'Schematic: Export HPGL',
      deprecated: true,
      cliOnly: false,
    });
    JOB_REGISTRY.Register('sch_erc', 'schematic', 'Schematic: Perform ERC', () => new JOB_SCH_ERC());

    // `kicad-cli` commands whose job classes have no `REGISTER_JOB` at 10.0.6.
    // They run by name (`RunJob`), never from a jobset. Titles are the CLI's own
    // `add_description` strings.
    JOB_REGISTRY.RegisterCli(
      'fp_export_svg',
      'footprint',
      'Exports the footprint or entire footprint library to SVG',
      () => new JOB_FP_EXPORT_SVG(),
    );
    JOB_REGISTRY.RegisterCli(
      'fp_upgrade',
      'footprint',
      'Upgrades the footprint library to the current kicad version format',
      () => new JOB_FP_UPGRADE(),
    );
    JOB_REGISTRY.RegisterCli(
      'sym_export_svg',
      'symbol',
      'Exports the symbol or entire symbol library to SVG',
      () => new JOB_SYM_EXPORT_SVG(),
    );
    JOB_REGISTRY.RegisterCli(
      'sym_upgrade',
      'symbol',
      'Upgrades the symbol library to the current kicad version format',
      () => new JOB_SYM_UPGRADE(),
    );
    JOB_REGISTRY.RegisterCli(
      'upgrade',
      'schematic',
      "Upgrade the schematic file's format to the latest one",
      () => new JOB_SCH_UPGRADE(),
    );
    JOB_REGISTRY.RegisterCli(
      'pythonbom',
      'schematic',
      'Schematic PythonBOM export',
      () => new JOB_EXPORT_SCH_PYTHONBOM(),
    );
  }
}
