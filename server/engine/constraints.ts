// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * The constraint set, applied to a live board session.
 *
 * `common/constraints/` owns the model, the sidecar and the `.kicad_dru`
 * generator; this module is the engine half: it reads the board's nets, turns
 * the set into DRC rules, and answers the per-net report the manager panel
 * shows. It never re-implements the resolver — `resolveConstraint` is the only
 * order, as the contract requires.
 */
import type { ConstraintProblem } from '@vyzorix/common/constraints/constraint_model.js';
import { parseConstraintSet } from '@vyzorix/common/constraints/constraint_file.js';
import { generateDrcRules } from '@vyzorix/common/constraints/constraint_to_drc.js';
import { NETCLASS } from '@vyzorix/common/netclass.js';
import {
  constraintReportForBoard,
  netNamesOfBoard,
  type BoardConstraintRow,
} from '@vyzorix/pcbnew/constraints/constraint_board.js';
import type { Session } from './sessions.js';

/** One net's effective values, and the rule that set each. */
export type ConstraintRow = BoardConstraintRow;

export interface ConstraintReport {
  rows: ConstraintRow[];
  problems: ConstraintProblem[];
  warnings: string[];
}

export interface ConstraintApplyResult {
  ok: boolean;
  problems: ConstraintProblem[];
  warnings: string[];
  /** The `.kicad_dru` text the set generated. */
  drcText: string;
  netclassAssignments: Record<string, string[]>;
}

/** The board's nets, by name, excluding the unconnected net. */
export function netNamesOf(s: Session): string[] {
  return netNamesOfBoard(s.board);
}

/**
 * The rules the DRC engine should read: the project's own `.kicad_dru`, then
 * the generated block. The generated text's `(version 1)` is dropped when it is
 * appended, because a file carries the form once.
 */
export function effectiveRulesText(s: Session): string | null {
  const generated = s.constraintDrcText ?? '';
  if (generated === '') return s.rulesText;
  if (s.rulesText === null || s.rulesText.trim() === '') return generated;

  const body = generated.replace(/^\(version 1\)\s*/, '');
  return `${s.rulesText}\n\n${body}`;
}

/** Read a sidecar, generate its rules, and make them this session's DRC rules. */
export function applyConstraintSet(s: Session, aText: string): ConstraintApplyResult {
  const { set, problems } = parseConstraintSet(aText);

  if (problems.length > 0) {
    return { ok: false, problems, warnings: [], drcText: '', netclassAssignments: {} };
  }

  const generated = generateDrcRules(set, { nets: netNamesOf(s) });

  // A net-, bus- or group-scoped rule reaches DRC as a generated netclass plus
  // an assignment (`constraint_to_drc.ts`), and the assignment lives in the
  // project's net settings, not in the `.kicad_dru`. Without this the generated
  // rule's condition matches nothing and DRC reports no violation at all.
  restoreNetclassAssignments(s);
  applyNetclassAssignments(s, generated.netclassAssignments);

  s.constraintSet = set;
  s.constraintDrcText = generated.text;

  return {
    ok: true,
    problems: [],
    warnings: generated.warnings,
    drcText: generated.text,
    netclassAssignments: generated.netclassAssignments,
  };
}

/** Give each net the generated class, creating the class if the set is the first to use it. */
function applyNetclassAssignments(s: Session, aAssignments: Record<string, string[]>): void {
  const settings = s.board.GetDesignSettings().m_NetSettings;
  const previous = new Map<string, Set<string> | null>();
  const created: string[] = [];

  for (const [className, nets] of Object.entries(aAssignments)) {
    if (!settings.GetNetclasses().has(className)) {
      // A generated class starts from the default's values, as Board Setup's
      // "Add" does; the rule's own constraints are what it is for.
      const fallback = settings.GetDefaultNetclass();
      const netclass = new NETCLASS(className);
      netclass.SetClearance(fallback.GetClearance());
      netclass.SetTrackWidth(fallback.GetTrackWidth());
      netclass.SetViaDiameter(fallback.GetViaDiameter());
      netclass.SetViaDrill(fallback.GetViaDrill());
      netclass.SetDiffPairWidth(fallback.GetDiffPairWidth());
      netclass.SetDiffPairGap(fallback.GetDiffPairGap());
      netclass.SetuViaDiameter(fallback.GetuViaDiameter());
      netclass.SetuViaDrill(fallback.GetuViaDrill());
      settings.SetNetclass(className, netclass);
      created.push(className);
    }

    for (const net of nets) {
      if (!previous.has(net)) {
        const had = settings.GetNetclassLabelAssignments().get(net);
        previous.set(net, had ? new Set(had) : null);
      }

      settings.SetNetclassLabelAssignment(net, new Set([className]));
    }
  }

  settings.ClearAllCaches();
  s.constraintAssignments = previous;
  s.constraintNetclasses = created;
}

/** Put back whatever netclass assignments and classes the last set brought in. */
function restoreNetclassAssignments(s: Session): void {
  const previous = s.constraintAssignments;

  s.constraintAssignments = null;

  if (!previous) return;

  const settings = s.board.GetDesignSettings().m_NetSettings;

  for (const [net, had] of previous) {
    if (had === null) settings.ClearNetclassLabelAssignment(net);
    else settings.SetNetclassLabelAssignment(net, had);
  }

  for (const className of s.constraintNetclasses ?? []) {
    settings.GetNetclasses().delete(className);
  }

  s.constraintNetclasses = null;
  settings.ClearAllCaches();
}

/** Drop the applied set; the session's own `.kicad_dru` is untouched. */
export function clearConstraintSet(s: Session): void {
  restoreNetclassAssignments(s);
  s.constraintSet = null;
  s.constraintDrcText = '';
}

/** Every net's effective values under a set. */
export function constraintReport(s: Session, aText: string): ConstraintReport {
  const { set, problems } = parseConstraintSet(aText);
  return { rows: constraintReportForBoard(s.board, set), problems, warnings: [] };
}
