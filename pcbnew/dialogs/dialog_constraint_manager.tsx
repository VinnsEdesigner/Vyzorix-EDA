// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * The constraint manager: the set as a table, and every net's effective values.
 *
 * The set is `common/constraints/`; the per-net resolution is
 * `pcbnew/constraints/constraint_board.ts`; the `.kicad_dru` text is
 * `constraint_to_drc.ts`. This dialog is the editor over those — it owns no
 * rule of its own, which is the contract's central-value rule.
 *
 * A rule's scope decides where it applies, so the table's first two columns are
 * the scope; the rest are the values. A blank value means "inherit", never zero.
 */
import { Button, CheckBox, Choice, StaticText, TextCtrl } from '@vyzorix/wx/controls.js';
import { DialogShim } from '@vyzorix/common/dialog_shim.js';
import { _ } from '@vyzorix/wx/translation.js';
import { useMemo, useState, type JSX } from 'react';
import {
  type ConstraintRule,
  type ConstraintScopeKind,
  type ConstraintValues,
} from '@vyzorix/common/constraints/constraint_model.js';
import {
  parseConstraintSet,
  serialiseConstraintSet,
} from '@vyzorix/common/constraints/constraint_file.js';
import { generateDrcRules } from '@vyzorix/common/constraints/constraint_to_drc.js';
import { constraintSetToCsv } from '@vyzorix/common/constraints/constraint_csv.js';
import {
  constraintReportForBoard,
  netNamesOfBoard,
} from '../constraints/constraint_board.js';
import type { BOARD } from '../board.js';

const SCOPES: readonly ConstraintScopeKind[] = [
  'class',
  'net',
  'bus',
  'diff_pair',
  'match_group',
  'pin_pair',
];

/** The numeric fields the table edits, in display order. */
const COLUMNS: readonly { key: keyof ConstraintValues; label: string }[] = [
  { key: 'clearance', label: 'Clearance' },
  { key: 'trackWidth', label: 'Width' },
  { key: 'diffPairGap', label: 'Gap' },
  { key: 'lengthMin', label: 'Len min' },
  { key: 'lengthMax', label: 'Len max' },
  { key: 'skew', label: 'Skew' },
  { key: 'viaCountMax', label: 'Vias' },
  { key: 'targetImpedance', label: 'Z0' },
];

const rowStyle = { display: 'flex', gap: 4, alignItems: 'center' } as const;
const cellStyle = { width: 74 } as const;

/** A number that is typed freely and committed on blur/Enter. */
function NumberCell({
  value,
  onCommit,
  label,
}: {
  value: number | undefined;
  onCommit: (aValue: number | undefined) => void;
  label: string;
}): JSX.Element {
  const [draft, setDraft] = useState(value === undefined ? '' : String(value));

  const commit = (): void => {
    const parsed = Number(draft);
    if (draft.trim() === '') onCommit(undefined);
    else if (Number.isFinite(parsed)) onCommit(parsed);
    else setDraft(value === undefined ? '' : String(value));
  };

  return (
    <div style={cellStyle}>
      <TextCtrl
        ariaLabel={label}
        value={draft}
        onChange={setDraft}
        onEnter={commit}
        onBlur={commit}
      />
    </div>
  );
}

export function ConstraintManagerDialog({
  board,
  onClose,
}: {
  board: BOARD;
  onClose: () => void;
}): JSX.Element {
  const [text, setText] = useState(() => serialiseConstraintSet({ version: 1, rules: [] }));
  const [showJson, setShowJson] = useState(false);

  const parsed = useMemo(() => parseConstraintSet(text), [text]);
  const report = useMemo(() => constraintReportForBoard(board, parsed.set), [board, parsed.set]);
  const drc = useMemo(
    () => generateDrcRules(parsed.set, { nets: netNamesOfBoard(board) }),
    [board, parsed.set],
  );

  const write = (aRules: ConstraintRule[]): void => {
    setText(serialiseConstraintSet({ ...parsed.set, rules: aRules }));
  };

  const patchRule = (aId: string, aPatch: Partial<ConstraintRule>): void => {
    write(parsed.set.rules.map((rule) => (rule.id === aId ? { ...rule, ...aPatch } : rule)));
  };

  const patchValue = (aId: string, aKey: keyof ConstraintValues, aValue: unknown): void => {
    write(
      parsed.set.rules.map((rule) => {
        if (rule.id !== aId) return rule;
        const values = { ...rule.values };
        if (aValue === undefined) delete (values as Record<string, unknown>)[aKey];
        else (values as Record<string, unknown>)[aKey] = aValue;
        return { ...rule, values };
      }),
    );
  };

  const addRule = (): void => {
    write([
      ...parsed.set.rules,
      {
        id: `r${Date.now().toString(36)}`,
        name: 'New rule',
        enabled: true,
        priority: 0,
        scope: { kind: 'net', value: '' },
        values: {},
        source: 'user',
      },
    ]);
  };

  const download = (aName: string, aText: string): void => {
    const blob = new Blob([aText], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = aName;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <DialogShim
      title={_('Constraint Manager')}
      onClose={onClose}
      style={{ width: 1040, maxWidth: '97vw' }}
    >
      <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start' }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <StaticText label={_('Rules')} />
          <div style={{ border: '1px solid var(--ze-border, #d6d6d6)', padding: 4 }}>
            {parsed.set.rules.length === 0 && (
              <div style={{ padding: 6 }}>
                <StaticText label={_('No rules yet. Use Add rule.')} />
              </div>
            )}
            {parsed.set.rules.map((rule) => (
              <div key={rule.id} style={{ ...rowStyle, margin: '3px 0' }}>
                <CheckBox
                  label=""
                  ariaLabel={_('Enabled')}
                  checked={rule.enabled}
                  onChange={(enabled) => patchRule(rule.id, { enabled })}
                />
                <div style={{ width: 96 }}>
                  <Choice
                    ariaLabel={_('Scope')}
                    choices={[...SCOPES]}
                    choice={{
                      value: SCOPES.indexOf(rule.scope.kind),
                      onChange: (i) =>
                        patchRule(rule.id, { scope: { ...rule.scope, kind: SCOPES[i]! } }),
                    }}
                  />
                </div>
                <div style={{ width: 130 }}>
                  <TextCtrl
                    ariaLabel={_('Scope value')}
                    value={rule.scope.value}
                    onChange={(value) => patchRule(rule.id, { scope: { ...rule.scope, value } })}
                  />
                </div>
                {COLUMNS.map((column) => (
                  <NumberCell
                    key={`${rule.id}:${column.key}`}
                    label={`${rule.scope.value} ${column.label}`}
                    value={rule.values[column.key] as number | undefined}
                    onCommit={(value) => patchValue(rule.id, column.key, value)}
                  />
                ))}
                <Button
                  label={_('Remove')}
                  exactFit
                  onClick={() => write(parsed.set.rules.filter((r) => r.id !== rule.id))}
                />
              </div>
            ))}
          </div>
          <div style={{ ...rowStyle, marginTop: 6 }}>
            <Button label={_('Add rule')} onClick={addRule} />
            <Button
              label={_('Import / export JSON')}
              exactFit
              onClick={() => setShowJson(!showJson)}
            />
            <Button
              label={_('Download CSV')}
              exactFit
              onClick={() => download('constraints.csv', constraintSetToCsv(parsed.set))}
            />
            <Button
              label={_('Download JSON')}
              exactFit
              onClick={() => download('project.vyz_constraints', text)}
            />
          </div>
          {showJson && (
            <TextCtrl
              ariaLabel={_('Constraint set JSON')}
              multiLine
              value={text}
              onChange={setText}
            />
          )}
          {parsed.problems.length > 0 && (
            <div style={{ color: 'var(--ze-error, #c33)', marginTop: 4 }}>
              {parsed.problems.map((p) => (
                <div key={`${p.path}:${p.message}`}>
                  {p.path}: {p.message}
                </div>
              ))}
            </div>
          )}
          {drc.warnings.length > 0 && (
            <div style={{ opacity: 0.8, marginTop: 4 }}>
              {drc.warnings.map((w) => (
                <div key={w}>{w}</div>
              ))}
            </div>
          )}
        </div>

        <div style={{ flex: 1, minWidth: 0 }}>
          <StaticText label={_('Nets')} />
          <div
            style={{
              maxHeight: 320,
              overflow: 'auto',
              border: '1px solid var(--ze-border, #d6d6d6)',
            }}
          >
            <div style={{ ...rowStyle, fontWeight: 'bold', padding: '2px 6px' }}>
              <span style={{ flex: 1 }}>{_('Net')}</span>
              <span style={{ width: 80 }}>{_('Class')}</span>
              <span style={{ width: 60 }}>{_('Clear')}</span>
              <span style={{ width: 50 }}>{_('Width')}</span>
              <span style={{ width: 50 }}>{_('Len')}</span>
              <span style={{ width: 50 }}>{_('Skew')}</span>
              <span style={{ width: 40 }}>{_('Z0')}</span>
            </div>
            {report.map((row) => (
              <div key={row.net} style={{ ...rowStyle, padding: '1px 6px' }}>
                <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {row.net}
                </span>
                <span style={{ width: 80 }}>{row.netclass}</span>
                <span style={{ width: 60 }}>{row.values.clearance ?? ''}</span>
                <span style={{ width: 50 }}>{row.values.trackWidth ?? ''}</span>
                <span style={{ width: 50 }}>{row.values.lengthMax ?? ''}</span>
                <span style={{ width: 50 }}>{row.values.skew ?? ''}</span>
                <span style={{ width: 40 }}>{row.values.targetImpedance ?? ''}</span>
              </div>
            ))}
          </div>

          <div style={{ ...rowStyle, marginTop: 6 }}>
            <StaticText label={_('Generated .kicad_dru')} />
            <Button
              label={_('Download')}
              exactFit
              onClick={() => download('constraints.kicad_dru', drc.text)}
            />
          </div>
          <pre
            style={{
              maxHeight: 180,
              overflow: 'auto',
              margin: 0,
              padding: 8,
              fontSize: 11,
              whiteSpace: 'pre-wrap',
              border: '1px solid var(--ze-border, #d6d6d6)',
            }}
          >
            {drc.text}
          </pre>
        </div>
      </div>

      <div className="ze-modal-footer">
        <Button label={_('Close')} isDefault onClick={onClose} />
      </div>
    </DialogShim>
  );
}

/** The value keys the dialog edits; exported so a test can pin the set. */
export const CONSTRAINT_MANAGER_COLUMNS = COLUMNS.map((c) => c.key);
