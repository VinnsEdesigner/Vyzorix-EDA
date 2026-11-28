// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * "Update PCB from Schematic", as the engine can do it.
 *
 * `BOARD_NETLIST_UPDATER` is the whole of KiCad's implementation of that dialog,
 * ported already; what it lacks headless is the two halves the app supplies — a
 * frame and a footprint loader. This module is those two halves and nothing
 * else, so the walk, the commit and the report stay exactly KiCad's.
 *
 * ### Why this is a tool and not a script
 *
 * Comparing a board against its netlist pad by pad is the check DRC cannot make:
 * a pad on the wrong net clears perfectly. Done by hand it is slow enough that
 * nobody does it, which is how a board ends up one schematic revision behind.
 * The updater already computes the difference in order to apply it, so a dry run
 * costs nothing extra.
 *
 * ### The loader
 *
 * There is no footprint library behind a headless engine. Two sources exist, in
 * this order: `.kicad_mod` text supplied in the request (keyed by board
 * reference), and the board's own copy of a footprint with that library id. So a
 * part the board already has can be replaced from itself, and a part it lacks
 * can be added by sending its footprint file.
 */
import type { LIB_ID } from '@vyzorix/common/lib_id.js';
import type { NETLIST } from '@vyzorix/common/netlist_reader/netlist.js';
import { Reporter, RPT_SEVERITY_ERROR, RPT_SEVERITY_WARNING } from '@vyzorix/common/reporter.js';
import { SETTINGS_MANAGER } from '@vyzorix/common/settings/settings_manager.js';
import type { BOARD } from '@vyzorix/pcbnew/board.js';
import type { FOOTPRINT } from '@vyzorix/pcbnew/footprint.js';
import {
  BOARD_NETLIST_UPDATER,
  type NETLIST_FOOTPRINT_LOADER,
  type NETLIST_UPDATER_FRAME,
} from '@vyzorix/pcbnew/netlist_reader/board_netlist_updater.js';
import { loadKicadNetlist } from '@vyzorix/pcbnew/netlist_reader/kicad_netlist_reader.js';
import { ParseFootprintFile } from '@vyzorix/pcbnew/pcb_io/kicad_sexpr/pcb_io_kicad_sexpr.js';

/** One line of the updater's report, in the caller's terms. */
export interface ReportLine {
  severity: 'error' | 'warning' | 'info';
  message: string;
}

export interface UpdateOptions {
  dryRun: boolean;
  replaceFootprints: boolean;
  deleteUnusedFootprints: boolean;
  updateFields: boolean;
  lookupByTimestamp: boolean;
  /** `.kicad_mod` text, keyed by the board reference it belongs to. */
  footprints: readonly { ref: string; text: string }[];
}

export interface UpdateResult {
  lines: ReportLine[];
  errors: number;
  warnings: number;
  addedFootprints: number;
  changedPads: number;
  netlistPins: number;
}

/** RPT_SEVERITY → the word a caller reads. */
function severityOf(aSeverity: number): ReportLine['severity'] {
  if (aSeverity & RPT_SEVERITY_ERROR) return 'error';
  if (aSeverity & RPT_SEVERITY_WARNING) return 'warning';
  return 'info';
}

/**
 * How many pads the updater reassigned, counted from its own report.
 *
 * Not a before/after diff of the board: on a dry run the board is not touched,
 * so a diff reports zero changes for a run that found thirty. The lines are the
 * updater's own account of what it did — "Reconnect C3 pin 1 from GND to /SW."
 * — which is the same in both modes, so the check and the update answer alike.
 */
function countPadChanges(aLines: readonly ReportLine[]): number {
  let changes = 0;
  for (const line of aLines) {
    // The past tense is the apply pass, the present the dry run.
    if (/^Reconnect(ed)? \S+ pin \S+ from /.test(line.message)) changes += 1;
    // A pad the board had no net on at all counts too: it was not connected.
    else if (/^Connect(ed)? \S+ pin \S+ to /.test(line.message)) changes += 1;
  }
  return changes;
}

/**
 * The footprint loader, from what the request supplied and what the board has.
 *
 * A footprint handed out is a fresh copy with its nets cleared, as the library
 * adapters do: the updater assigns nets itself, and sharing one object between
 * two references would tie them together.
 */
function makeLoader(
  aBoard: BOARD,
  aNetlist: NETLIST,
  aSupplied: readonly { ref: string; text: string }[],
): NETLIST_FOOTPRINT_LOADER {
  // Which library id each supplied reference actually asks for, straight from
  // the netlist: the caller keyed its files by reference, not by library name.
  const suppliedByFpid = new Map<string, string>();
  for (const component of aNetlist.Components()) {
    const match = aSupplied.find((s) => s.ref === component.GetReference());
    if (match && !suppliedByFpid.has(component.GetFPID())) {
      suppliedByFpid.set(component.GetFPID(), match.text);
    }
  }

  const onBoard = new Map<string, FOOTPRINT>();
  for (const fp of aBoard.Footprints()) {
    const fpid = fp.GetFPID();
    if (fpid) onBoard.set(fpid.Format(), fp);
  }

  return (aFootprintId: LIB_ID): FOOTPRINT | null => {
    const key = aFootprintId.Format();
    const text = suppliedByFpid.get(key);
    if (text) {
      const fp = ParseFootprintFile(text);
      fp.SetFPID(aFootprintId);
      fp.ClearAllNets();
      return fp;
    }

    // No library: the board's own copy is the only shape available, and only
    // for a footprint that is already placed.
    const existing = onBoard.get(key);
    return existing ? (existing.Duplicate(false) as FOOTPRINT) : null;
  };
}

/** A board needs its project before the updater runs (`SynchronizeComponentClasses`). */
function ensureProject(aBoard: BOARD): void {
  if (aBoard.GetProject()) return;
  const manager = new SETTINGS_MANAGER();
  manager.LoadProject('engine.kicad_pro', {});
  aBoard.SetProject(manager.Prj());
}

/**
 * Run the update. With `dryRun`, the board is left exactly as it was.
 */
export function updateFromNetlist(
  aFrame: NETLIST_UPDATER_FRAME,
  aBoard: BOARD,
  aNetlistText: string,
  aOptions: UpdateOptions,
): UpdateResult {
  const netlist = loadKicadNetlist(aNetlistText);
  ensureProject(aBoard);

  const reporter = new Reporter();

  const updater = new BOARD_NETLIST_UPDATER(
    aFrame,
    aBoard,
    makeLoader(aBoard, netlist, aOptions.footprints),
  );
  updater.SetReporter(reporter);
  updater.SetIsDryRun(aOptions.dryRun);
  updater.SetReplaceFootprints(aOptions.replaceFootprints);
  updater.SetDeleteUnusedFootprints(aOptions.deleteUnusedFootprints);
  updater.SetUpdateFields(aOptions.updateFields);
  updater.SetRemoveExtraFields(false);
  updater.SetTransferGroups(false);
  updater.SetOverrideLocks(true);
  updater.UpdateNetlist(netlist);

  const lines = reporter.lines.map((l) => ({
    severity: severityOf(l.severity),
    message: l.message,
  }));

  let netlistPins = 0;
  for (const component of netlist.Components()) netlistPins += component.GetPinCount();

  return {
    lines,
    errors: updater.GetErrorCount(),
    warnings: updater.GetWarningCount(),
    addedFootprints: updater.GetAddedFootprints().length,
    changedPads: countPadChanges(lines),
    netlistPins,
  };
}
