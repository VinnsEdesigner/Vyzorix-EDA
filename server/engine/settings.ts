// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * Design rules as something a caller can read and change.
 *
 * Two numbers decide whether a board is manufacturable and whether the router
 * can lay a power path: the clearance a net needs, and the width its tracks are
 * made. Both live in a netclass, and both are read by the DRC engine *and* the
 * router — so setting them here changes what the engine checks and what it
 * draws, rather than leaving the check behind the copper.
 *
 * The third thing here is severity. A DRC rule can be an error, a warning, or
 * ignored; ignoring one is how a designer says "this board does not care about
 * silkscreen over a pad" without deleting the rule. `ma_DRCSeverities` is keyed
 * by `PCB_DRC_CODE`, so this exposes the code *and* KiCad's stable settings key
 * (`silk_overlap`, `unconnected_items`) — the code is what a diagnostic carries,
 * the key is what a project file stores, and a caller wiring the two together
 * needs both.
 *
 * ### Scope
 *
 * Netclasses are project data in KiCad (`.kicad_pro`), not board data, and the
 * engine's board is a copy. Edits here change the session — what it will check
 * and route — and are deliberately not written into the `.kicad_pcb`.
 */
import { NETCLASS } from '@vyzorix/common/netclass.js';
import {
  RPT_SEVERITY_ERROR,
  RPT_SEVERITY_IGNORE,
  RPT_SEVERITY_WARNING,
} from '@vyzorix/common/reporter.js';
import type { BOARD } from '@vyzorix/pcbnew/board.js';
import { DRC_ITEM } from '@vyzorix/pcbnew/drc/drc_item.js';

export interface NetclassSummary {
  name: string;
  clearance: number;
  trackWidth: number;
  viaDiameter: number;
  viaDrill: number;
  diffPairWidth: number;
  diffPairGap: number;
  isDefault: boolean;
  nets: string[];
  compositeMembers: string[];
}

export interface SeveritySetting {
  rule: string;
  severity: 'error' | 'warning' | 'ignore' | 'exclusion';
  errorCode: number;
}

export interface BoardSettings {
  netclasses: NetclassSummary[];
  severities: SeveritySetting[];
  minClearance: number;
  minTrackWidth: number;
  minViaDiameter: number;
  minThroughHole: number;
  copperEdgeClearance: number;
  silkClearance: number;
  /** Individual violations excluded from the report, by exclusion key. */
  exclusions: string[];
}

/** RPT_SEVERITY → the word a caller reads, and back. */
function severityName(aSeverity: number): SeveritySetting['severity'] {
  if (aSeverity === RPT_SEVERITY_IGNORE) return 'ignore';
  if (aSeverity === RPT_SEVERITY_WARNING) return 'warning';
  if (aSeverity === RPT_SEVERITY_ERROR) return 'error';
  return 'exclusion';
}

const SEVERITIES: Record<string, number> = {
  error: RPT_SEVERITY_ERROR,
  warning: RPT_SEVERITY_WARNING,
  ignore: RPT_SEVERITY_IGNORE,
};

/** Nets each class owns, from the board's label assignments. */
function netsOf(aBoard: BOARD): Map<string, string[]> {
  const byClass = new Map<string, string[]>();
  for (const [net, classes] of aBoard
    .GetDesignSettings()
    .m_NetSettings.GetNetclassLabelAssignments()) {
    for (const name of classes) {
      const list = byClass.get(name) ?? [];
      list.push(net);
      byClass.set(name, list);
    }
  }
  for (const list of byClass.values()) list.sort((a, b) => a.localeCompare(b));
  return byClass;
}

function summarise(aNetclass: NETCLASS, aIsDefault: boolean, aNets: string[]): NetclassSummary {
  return {
    name: aNetclass.GetName(),
    clearance: aNetclass.GetClearance(),
    trackWidth: aNetclass.GetTrackWidth(),
    viaDiameter: aNetclass.GetViaDiameter(),
    viaDrill: aNetclass.GetViaDrill(),
    diffPairWidth: aNetclass.GetDiffPairWidth(),
    diffPairGap: aNetclass.GetDiffPairGap(),
    isDefault: aIsDefault,
    nets: aNets,
    compositeMembers: [],
  };
}

export function readSettings(aBoard: BOARD): BoardSettings {
  const bds = aBoard.GetDesignSettings();
  const settings = bds.m_NetSettings;
  const nets = netsOf(aBoard);

  const netclasses: NetclassSummary[] = [
    summarise(
      settings.GetDefaultNetclass(),
      true,
      nets.get(settings.GetDefaultNetclass().GetName()) ?? [],
    ),
  ];
  for (const [, netclass] of [...settings.GetNetclasses()].sort(([a], [b]) => a.localeCompare(b))) {
    if (netclass.GetName() === settings.GetDefaultNetclass().GetName()) continue;
    netclasses.push(summarise(netclass, false, nets.get(netclass.GetName()) ?? []));
  }

  const severities: SeveritySetting[] = [];
  for (const item of DRC_ITEM.allItemTypes) {
    const key = item.GetSettingsKey();
    const code = item.GetErrorCode();
    if (!key || code <= 0) continue; // headings and internals carry no severity
    const severity = bds.m_DRCSeverities.get(code);
    if (severity === undefined) continue;
    severities.push({ rule: key, severity: severityName(severity), errorCode: code });
  }
  severities.sort((a, b) => a.rule.localeCompare(b.rule));

  return {
    netclasses,
    severities,
    minClearance: bds.m_MinClearance,
    minTrackWidth: bds.m_TrackMinWidth,
    minViaDiameter: bds.m_ViasMinSize,
    minThroughHole: bds.m_MinThroughDrill,
    copperEdgeClearance: bds.m_CopperEdgeClearance,
    silkClearance: bds.m_SilkClearance,
    exclusions: [...bds.m_DrcExclusions].sort((a, b) => a.localeCompare(b)),
  };
}

export interface NetclassEdit {
  name: string;
  clearance?: number;
  trackWidth?: number;
  viaDiameter?: number;
  viaDrill?: number;
  diffPairWidth?: number;
  diffPairGap?: number;
  nets: readonly string[];
}

/**
 * The session's settings, as the `.kicad_pro` a freshly built board reads them
 * from.
 *
 * DRC does not run on this board: it re-parses the text and applies the project
 * to the copy (`loadBoardForDrc`), because a job must not depend on a session
 * that may be edited underneath it. Netclasses and severities live in the
 * project, so a caller that changes one has to say so in the project too — this
 * renders exactly that, merged into whatever project text the session already
 * had, and is skipped entirely when nothing was changed.
 */
export function projectTextFor(aBoard: BOARD, aProjectText: string | null): string | null {
  const bds = aBoard.GetDesignSettings();
  const settings = bds.m_NetSettings;
  const mm = (aIu: number): number => aIu / 1e6;

  let project: Record<string, unknown> = {};
  if (aProjectText) {
    try {
      const parsed = JSON.parse(aProjectText) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        project = parsed as Record<string, unknown>;
      }
    } catch {
      project = {};
    }
  }

  // Classes are patched in place: a project file carries colours, tuning
  // profiles and widths this server does not model, and a save that dropped
  // them would be a save that lost the user's work.
  const existing = Array.isArray((project.net_settings as { classes?: unknown })?.classes)
    ? ((project.net_settings as { classes: unknown[] }).classes ?? [])
    : [];
  const classes: Record<string, unknown>[] = [];
  const push = (aNetclass: NETCLASS, aIsDefault: boolean): void => {
    const name = aNetclass.GetName();
    const prior = existing.find(
      (c): c is Record<string, unknown> =>
        !!c && typeof c === 'object' && (c as { name?: unknown }).name === name,
    );
    classes.push({
      ...(prior ?? {}),
      name,
      priority: aIsDefault ? 2147483647 : aNetclass.GetPriority(),
      clearance: mm(aNetclass.GetClearance()),
      track_width: mm(aNetclass.GetTrackWidth()),
      via_diameter: mm(aNetclass.GetViaDiameter()),
      via_drill: mm(aNetclass.GetViaDrill()),
      diff_pair_width: mm(aNetclass.GetDiffPairWidth()),
      diff_pair_gap: mm(aNetclass.GetDiffPairGap()),
    });
  };
  push(settings.GetDefaultNetclass(), true);
  for (const [, nc] of settings.GetNetclasses()) {
    if (nc.GetName() !== settings.GetDefaultNetclass().GetName()) push(nc, false);
  }

  // `netclass_assignments` is `{ net: [class, ...] }` — a list per net, which is
  // how the schema reads it back. A bare string here loads as nothing.
  const assignments: Record<string, string[]> = {};
  for (const [net, names] of settings.GetNetclassLabelAssignments()) {
    const list = [...names];
    if (list.length > 0) assignments[net] = list;
  }

  const ruleSeverities: Record<string, string> = {};
  for (const item of DRC_ITEM.allItemTypes) {
    const key = item.GetSettingsKey();
    const code = item.GetErrorCode();
    if (!key || code <= 0) continue;
    const severity = bds.m_DRCSeverities.get(code);
    if (severity === undefined) continue;
    ruleSeverities[key] =
      severity === RPT_SEVERITY_IGNORE
        ? 'ignore'
        : severity === RPT_SEVERITY_WARNING
          ? 'warning'
          : 'error';
  }

  const board = (project.board ?? {}) as Record<string, unknown>;
  const design = (board.design_settings ?? {}) as Record<string, unknown>;
  const rules = (design.rules ?? {}) as Record<string, unknown>;

  const merged: Record<string, unknown> = {
    ...project,
    net_settings: {
      ...((project.net_settings ?? {}) as Record<string, unknown>),
      classes,
      netclass_assignments: assignments,
    },
    board: {
      ...board,
      design_settings: {
        ...design,
        rule_severities: ruleSeverities,
        drc_exclusions: [...bds.m_DrcExclusions].map((key) => [
          key,
          bds.m_DrcExclusionComments.get(key) ?? '',
        ]),
        rules: {
          ...rules,
          min_clearance: mm(bds.m_MinClearance),
          min_track_width: mm(bds.m_TrackMinWidth),
          min_via_diameter: mm(bds.m_ViasMinSize),
          min_through_hole_diameter: mm(bds.m_MinThroughDrill),
          min_copper_edge_clearance: mm(bds.m_CopperEdgeClearance),
          min_silk_clearance: mm(bds.m_SilkClearance),
        },
      },
    },
  };

  return JSON.stringify(merged);
}

/** The board's rules file, which `InitEngine` re-reads. */
export interface RulesSource {
  text: string | null;
  path: string;
}

export interface SettingsEdit {
  netclasses: readonly NetclassEdit[];
  severities: readonly { rule: string; severity: string }[];
  minClearance?: number;
  minTrackWidth?: number;
  minViaDiameter?: number;
  minThroughHole?: number;
  copperEdgeClearance?: number;
  silkClearance?: number;
  exclude?: readonly string[];
  include?: readonly string[];
  copperLayers?: number;
}

export interface SettingsOutcome {
  applied: number;
  errors: string[];
  notes: string[];
}

/**
 * Apply the edits, then hand back the settings as they now stand.
 *
 * Every change is made through the objects the engine already reads — the
 * netclass the router and DRC share, the severity map the reporter consults —
 * so there is nothing to re-apply and no second copy to drift.
 */
export function updateSettings(
  aBoard: BOARD,
  aEdit: SettingsEdit,
  aRules: RulesSource = { text: null, path: '' },
): SettingsOutcome {
  const bds = aBoard.GetDesignSettings();
  const settings = bds.m_NetSettings;
  const out: SettingsOutcome = { applied: 0, errors: [], notes: [] };

  const setIfGiven = (aValue: number | undefined, aApply: (v: number) => void): void => {
    if (aValue === undefined) return;
    if (!Number.isFinite(aValue) || aValue < 0) {
      out.errors.push(`${aValue} is not a length`);
      return;
    }
    aApply(aValue);
    out.applied += 1;
  };

  for (const edit of aEdit.netclasses) {
    const name = edit.name.trim();
    const isDefault =
      name === '' || name === 'Default' || name === settings.GetDefaultNetclass().GetName();
    let netclass = isDefault ? settings.GetDefaultNetclass() : settings.GetNetclasses().get(name);

    if (!netclass) {
      // A new class starts from the default's values, which is what KiCad's
      // netclass panel does on "Add" (`NETCLASS` has no clone of its own).
      const fallback = settings.GetDefaultNetclass();
      netclass = new NETCLASS(name);
      netclass.SetClearance(fallback.GetClearance());
      netclass.SetTrackWidth(fallback.GetTrackWidth());
      netclass.SetViaDiameter(fallback.GetViaDiameter());
      netclass.SetViaDrill(fallback.GetViaDrill());
      netclass.SetDiffPairWidth(fallback.GetDiffPairWidth());
      netclass.SetDiffPairGap(fallback.GetDiffPairGap());
      netclass.SetuViaDiameter(fallback.GetuViaDiameter());
      netclass.SetuViaDrill(fallback.GetuViaDrill());
      settings.SetNetclass(name, netclass);
      out.notes.push(`created netclass ${name}`);
    }

    setIfGiven(edit.clearance, (v) => netclass.SetClearance(v));
    setIfGiven(edit.trackWidth, (v) => netclass.SetTrackWidth(v));
    setIfGiven(edit.viaDiameter, (v) => netclass.SetViaDiameter(v));
    setIfGiven(edit.viaDrill, (v) => netclass.SetViaDrill(v));
    setIfGiven(edit.diffPairWidth, (v) => netclass.SetDiffPairWidth(v));
    setIfGiven(edit.diffPairGap, (v) => netclass.SetDiffPairGap(v));

    for (const net of edit.nets) {
      if (aBoard.FindNet(net) === null) {
        out.errors.push(`net ${net} is not on this board`);
        continue;
      }
      // A label assignment is how KiCad ties a net to a class with no pattern.
      settings.SetNetclassLabelAssignment(net, new Set([netclass.GetName()]));
      out.applied += 1;
    }

    if (!isDefault && edit.nets.length === 0 && settings.GetNetclasses().has(name)) {
      out.notes.push(`netclass ${name} has no nets assigned; it changes nothing until one is`);
    }
  }

  for (const key of aEdit.exclude ?? []) {
    if (!key.includes('|')) {
      out.errors.push(`${key} is not an exclusion key (an exclusion carries '|'-separated fields)`);
      continue;
    }
    bds.m_DrcExclusions.add(key);
    out.applied += 1;
  }

  for (const key of aEdit.include ?? []) {
    if (bds.m_DrcExclusions.delete(key)) out.applied += 1;
    else out.notes.push(`${key} was not excluded`);
  }

  for (const setting of aEdit.severities) {
    const item = DRC_ITEM.Create(setting.rule);
    if (!item) {
      out.errors.push(`no DRC rule named ${setting.rule}`);
      continue;
    }
    const severity = SEVERITIES[setting.severity];
    if (severity === undefined) {
      out.errors.push(`${setting.severity} is not a severity (error, warning, ignore)`);
      continue;
    }
    bds.m_DRCSeverities.set(item.GetErrorCode(), severity);
    out.applied += 1;
  }

  if (aEdit.copperLayers !== undefined) {
    if (aEdit.copperLayers < 2 || aEdit.copperLayers > 32) {
      out.errors.push(`${aEdit.copperLayers} is not a copper layer count (2..32)`);
    } else {
      bds.SetCopperLayerCount(aEdit.copperLayers);
      out.applied += 1;
    }
  }

  setIfGiven(aEdit.minClearance, (v) => {
    bds.m_MinClearance = v;
  });
  setIfGiven(aEdit.minTrackWidth, (v) => {
    bds.m_TrackMinWidth = v;
  });
  setIfGiven(aEdit.minViaDiameter, (v) => {
    bds.m_ViasMinSize = v;
  });
  setIfGiven(aEdit.minThroughHole, (v) => {
    bds.m_MinThroughDrill = v;
  });
  setIfGiven(aEdit.copperEdgeClearance, (v) => {
    bds.m_CopperEdgeClearance = v;
  });
  setIfGiven(aEdit.silkClearance, (v) => {
    bds.m_SilkClearance = v;
  });

  return out;
}
