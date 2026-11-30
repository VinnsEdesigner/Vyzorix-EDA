// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * A job's settings, as controls.
 *
 * The form is built from the job's own `JOB_PARAM` list — the same list the
 * file's `settings` object is written from — so every job type gets an editor
 * without a dialog written per type. `job_field_specs.ts` supplies the one
 * thing the parameters cannot say: which strings are an enum, and what they
 * accept.
 *
 * A parameter whose type is not one of boolean / number / string / list, or
 * whose enum value is not in the table's list (an older or newer file), falls
 * back to a text field showing the raw value — nothing is silently rewritten.
 */
import { JOB_REGISTRY } from '@vyzorix/common/jobs/job_registry.js';
import { CheckBox, Choice, StaticText, TextCtrl } from '@vyzorix/wx/controls.js';
import { useMemo, useState, type JSX } from 'react';
import { jobFieldSpec } from './job_field_specs.js';

const rowStyle = {
  display: 'flex',
  gap: 8,
  alignItems: 'center',
  margin: '3px 0',
  minHeight: 26,
} as const;
const labelStyle = { minWidth: 190, opacity: 0.85 } as const;

export function JobSettingsForm({
  type,
  settings,
  onChange,
}: {
  type: string;
  settings: Record<string, unknown>;
  onChange: (aSettings: Record<string, unknown>) => void;
}): JSX.Element {
  const job = useMemo(() => {
    const created = JOB_REGISTRY.CreateInstance(type);
    if (!created) return null;
    created.FromJson(settings);
    return created;
  }, [type, settings]);

  if (!job) return <StaticText label={`No job of type "${type}" is ported.`} />;

  return (
    <div>
      {job.GetParams().map((param) => (
        <Field
          key={param.jsonPath}
          type={type}
          path={param.jsonPath}
          value={param.value}
          defaultValue={param.defaultValue}
          onChange={(aValue) => onChange({ ...settings, [param.jsonPath]: aValue })}
        />
      ))}
    </div>
  );
}

function Field({
  type,
  path,
  value,
  defaultValue,
  onChange,
}: {
  type: string;
  path: string;
  value: unknown;
  defaultValue: unknown;
  onChange: (aValue: unknown) => void;
}): JSX.Element {
  const spec = jobFieldSpec(type, path);
  const text = spec?.label ?? path;
  const label = <StaticText label={text} />;

  if (spec?.choices) {
    const index = spec.choices.findIndex((c) => c.value === value);

    // An unknown value is shown, not snapped to the first choice.
    if (index !== -1) {
      return (
        <div style={rowStyle}>
          <div style={labelStyle}>{label}</div>
          <Choice
            ariaLabel={path}
            choices={spec.choices.map((c) => c.label ?? String(c.value))}
            choice={{
              value: index,
              onChange: (i) => onChange(spec.choices![i]!.value),
            }}
          />
        </div>
      );
    }
  }

  if (typeof value === 'boolean') {
    return (
      <div style={rowStyle}>
        <div style={labelStyle}>{label}</div>
        <CheckBox label="" ariaLabel={path} checked={value} onChange={onChange} />
      </div>
    );
  }

  if (typeof value === 'number') {
    return (
      <NumberField
        path={path}
        label={text}
        value={value}
        defaultValue={typeof defaultValue === 'number' ? defaultValue : value}
        onChange={onChange}
      />
    );
  }

  if (Array.isArray(value)) {
    return (
      <div style={rowStyle}>
        <div style={labelStyle}>{label}</div>
        <TextCtrl
          ariaLabel={path}
          multiLine
          value={value.map((v) => String(v)).join('\n')}
          onChange={(v) =>
            onChange(
              v
                .split('\n')
                .map((s) => s.trim())
                .filter((s) => s !== ''),
            )
          }
        />
      </div>
    );
  }

  return (
    <div style={rowStyle}>
      <div style={labelStyle}>{label}</div>
      <TextCtrl
        ariaLabel={path}
        value={value === null || value === undefined ? '' : String(value)}
        onChange={onChange}
      />
    </div>
  );
}

/**
 * A number, typed as text until it parses.
 *
 * A controlled field that only commits a parsed value cannot be typed into: the
 * first keystroke of "1.5" is "1", then "1." fails to parse and the field snaps
 * back. So the draft is local and the value is committed on blur or Enter.
 */
function NumberField({
  path,
  label,
  value,
  defaultValue,
  onChange,
}: {
  path: string;
  label: string;
  value: number;
  defaultValue: number;
  onChange: (aValue: unknown) => void;
}): JSX.Element {
  const [draft, setDraft] = useState(String(value));

  const commit = (): void => {
    const parsed = Number(draft);
    if (draft.trim() !== '' && Number.isFinite(parsed)) onChange(parsed);
    else setDraft(String(value));
  };

  return (
    <div style={rowStyle}>
      <div style={labelStyle}>
        <StaticText label={label} />
      </div>
      <TextCtrl
        ariaLabel={path}
        value={draft}
        onChange={setDraft}
        onEnter={commit}
        onBlur={commit}
        hint={String(defaultValue)}
      />
    </div>
  );
}
