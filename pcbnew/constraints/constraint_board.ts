// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * The constraint set resolved over a live BOARD — the manager panel's model.
 *
 * `common/constraints/` owns the model and the resolver; this file is the one
 * place a BOARD is turned into the targets the resolver needs (net name, its
 * effective netclass, the match groups it belongs to). The engine and the
 * editor both call it, so the panel and a headless run cannot disagree.
 */
import {
  resolveConstraint,
  type ConstraintSet,
  type ConstraintValues,
} from '@vyzorix/common/constraints/constraint_model.js';
import type { BOARD } from '../board.js';

/** One net's effective values, and the rule that set each. */
export interface BoardConstraintRow {
  net: string;
  netclass: string;
  values: ConstraintValues;
  sources: Partial<Record<keyof ConstraintValues, string>>;
}

/** The board's nets, by name, excluding the unconnected net. */
export function netNamesOfBoard(aBoard: BOARD): string[] {
  const names: string[] = [];

  for (const net of aBoard.GetNetInfo()) {
    const name = net.GetNetname();
    if (name !== '' && net.GetNetCode() !== 0) names.push(name);
  }

  return names.sort();
}

/** Match-group name → its members, as the report's target needs it. */
export function groupsByNet(aSet: ConstraintSet): Map<string, string[]> {
  const groups = new Map<string, string[]>();

  for (const rule of aSet.rules) {
    if (rule.scope.kind !== 'match_group' || rule.members === undefined) continue;
    for (const member of rule.members) {
      groups.set(member, [...(groups.get(member) ?? []), rule.scope.value]);
    }
  }

  return groups;
}

/** Every net's effective values under a set. */
export function constraintReportForBoard(
  aBoard: BOARD,
  aSet: ConstraintSet,
): BoardConstraintRow[] {
  const groups = groupsByNet(aSet);
  const netSettings = aBoard.GetDesignSettings().m_NetSettings;

  return netNamesOfBoard(aBoard).map((net) => {
    const netclass = netSettings.GetEffectiveNetClass(net).GetName();
    const resolved = resolveConstraint(aSet, {
      net,
      netclass,
      matchGroups: groups.get(net) ?? [],
    });

    return { net, netclass, values: resolved.values, sources: resolved.sources };
  });
}
