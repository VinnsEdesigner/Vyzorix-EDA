// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * The jobset editor, after `kicad/dialogs/panel_jobset.cpp` and its base.
 *
 * The layout is the panel's:
 *
 * - **Jobs** (proportion 3) is a three-column list — number, source (`PCB`/`SCH`),
 *   editable description — with the add / up / down / delete button row.
 * - **Destinations** (proportion 2) is a list of cards, one per destination, each
 *   with its type, its last-run status, its path and the properties / delete /
 *   generate / open-output row, and an add button under the list.
 * - The bottom row is **Save Jobset** and **Generate All Destinations**.
 *
 * The dialogs are the panel's too: **Add New Job** and **Add New Destination**
 * are `EDA_LIST_DIALOG`s with the source's titles and labels; a job's settings
 * open on a double-click (or Enter) in its row; a destination's properties open
 * its own dialog with Description / Format / Destination path / Include jobs.
 *
 * Two things a browser cannot do are handled rather than faked: a destination's
 * "open output" downloads the last run's files instead of launching a file
 * manager, and the properties dialog has no folder-browse button.
 */
import { Button, CheckBox, Choice, StaticBox, StaticText, TextCtrl } from '@vyzorix/wx/controls.js';
import { DialogShim } from '@vyzorix/common/dialog_shim.js';
import { EdaListDialog } from '@vyzorix/common/dialogs/eda_list_dialog.js';
import { KiBitmap } from '@vyzorix/common/bitmap.js';
import { StdBitmapButton } from '@vyzorix/common/widgets/std_bitmap_button.js';
import { BITMAPS } from '@vyzorix/include/bitmaps/bitmaps_list.js';
import { _ } from '@vyzorix/wx/translation.js';
import { useState, type JSX } from 'react';
import { JOB_REGISTRY } from '@vyzorix/common/jobs/job_registry.js';
import {
  parseJobset,
  type JOBSET,
  type JOBSET_DESTINATION,
  type JOBSET_JOB,
} from '@vyzorix/common/jobs/jobset.js';
import { JobSettingsForm } from './JobSettingsForm.js';
import {
  addDestination,
  addJob,
  jobDefaultDescription,
  jobsetJobTypes,
  jobsetText,
  jobTypeLabel,
  moveJob,
  removeDestination,
  removeJob,
  setDestinationDescription,
  setDestinationOnly,
  setDestinationPath,
  setJobDescription,
  setJobSettings,
} from './jobset_editor_model.js';

/** One file a run produced. */
export interface JobsetRunFile {
  name: string;
  bytes: Uint8Array;
}

/** One job's report. */
export interface JobsetRunJob {
  type: string;
  ok: boolean;
  messages: string[];
}

/** One destination's report. */
export interface JobsetRunDestination {
  id: string;
  description: string;
  type: string;
  ok: boolean;
  resolvedOutputPath: string;
  errors: string[];
  jobs: JobsetRunJob[];
  files: JobsetRunFile[];
}

/** What `RunJobset` answered, in the terms this dialog shows. */
export interface JobsetRunView {
  destinations: JobsetRunDestination[];
  problems: { path: string; message: string }[];
}

/** A fresh id, for a job or destination the user adds. */
function newId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') return globalThis.crypto.randomUUID();
  return `id-${Math.random().toString(36).slice(2)}`;
}

/** `PANEL_JOBSET::rebuildJobList`'s `COL_SOURCE`: the kiface a job runs in. */
function sourceOf(aType: string): string {
  switch (JOB_REGISTRY.GetDocumentKind(aType)) {
    case 'board':
      return 'PCB';
    case 'schematic':
      return 'SCH';
    case 'footprint':
      return 'FP';
    case 'symbol':
      return 'SYM';
    default:
      return '';
  }
}

/** `JobsetDestinationTypeInfos`: the destination's own bitmap (`jobset.cpp:41-47`). */
function destinationBitmap(aType: string): BITMAPS {
  return aType === 'archive' ? BITMAPS.zip : BITMAPS.small_folder;
}

/** `wxControl::Ellipsize( …, wxELLIPSIZE_MIDDLE, … )`, by characters. */
function middleEllipsis(aText: string, aMax = 58): string {
  if (aText.length <= aMax) return aText;
  const keep = Math.floor((aMax - 1) / 2);
  return `${aText.slice(0, keep)}…${aText.slice(-keep)}`;
}

const buttonRowStyle = { display: 'flex', gap: 4, alignItems: 'center' } as const;
const cardStyle = {
  border: '1px solid var(--ze-border, #d6d6d6)',
  borderRadius: 4,
  padding: 6,
  marginBottom: 6,
  background: 'var(--ze-panel, #f4f4f4)',
} as const;
const rowStyle = { display: 'flex', gap: 8, alignItems: 'center', margin: '4px 0' } as const;
const labelStyle = { minWidth: 130, opacity: 0.85 } as const;

export function JobsetEditorDialog({
  fileName,
  initialText,
  onSave,
  onRun,
  onClose,
}: {
  fileName: string;
  initialText: string;
  onSave?: (aText: string) => void;
  onRun?: (aText: string, aOnly?: readonly string[]) => Promise<JobsetRunView>;
  onClose: () => void;
}): JSX.Element {
  // Parsed once: the dialog edits a copy, so re-parsing on every keystroke would
  // throw away nothing and cost a parse per render.
  const [parsed] = useState(() => parseJobset(initialText, fileName));

  const [jobset, setJobset] = useState<JOBSET>(parsed.jobset);
  const [selectedJob, setSelectedJob] = useState<string | null>(null);
  const [settingsJob, setSettingsJob] = useState<string | null>(null);
  const [destProps, setDestProps] = useState<string | null>(null);
  const [addJobOpen, setAddJobOpen] = useState(false);
  const [addDestOpen, setAddDestOpen] = useState(false);
  const [run, setRun] = useState<JobsetRunView | null>(null);
  const [running, setRunning] = useState(false);
  const [runError, setRunError] = useState('');
  const [runLogOpen, setRunLogOpen] = useState(false);

  const types = jobsetJobTypes();

  const doRun = async (aOnly?: readonly string[]): Promise<void> => {
    if (!onRun) return;
    setRunning(true);
    setRunError('');
    try {
      const result = await onRun(jobsetText(jobset), aOnly);

      setRun((prev) => {
        if (!prev || !aOnly) return result;
        const byId = new Map(prev.destinations.map((d) => [d.id, d]));
        for (const d of result.destinations) byId.set(d.id, d);
        return {
          destinations: jobset.destinations
            .map((d) => byId.get(d.id))
            .filter((d): d is JobsetRunDestination => d !== undefined),
          problems: result.problems,
        };
      });
      setRunLogOpen(true);
    } catch (e) {
      setRunError(e instanceof Error ? e.message : String(e));
    } finally {
      setRunning(false);
    }
  };

  const download = (aFile: JobsetRunFile): void => {
    const blob = new Blob([aFile.bytes as unknown as BlobPart]);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = aFile.name.split('/').pop() || 'file';
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <DialogShim
      title={`${_('Jobset')}: ${fileName}`}
      onClose={onClose}
      style={{ width: 960, maxWidth: '96vw' }}
    >
      {parsed.problems.length > 0 && (
        <div style={{ color: 'var(--ze-error, #c33)', marginBottom: 8 }}>
          {parsed.problems.map((p) => (
            <div key={p.path}>
              {p.path}: {p.message}
            </div>
          ))}
        </div>
      )}

      <div style={{ display: 'flex', gap: 10, alignItems: 'stretch' }}>
        <div style={{ flex: 3, minWidth: 0 }}>
          <StaticBox label={_('Jobs')}>
            <div style={{ maxHeight: 340, overflow: 'auto', border: '1px solid var(--ze-border, #d6d6d6)' }}>
              {jobset.jobs.length === 0 && (
                <div style={{ padding: 8 }}>
                  <StaticText label={_('No jobs yet. Use + to add one.')} />
                </div>
              )}
              {jobset.jobs.map((job, i) => (
                <div
                  key={job.id}
                  style={{
                    display: 'flex',
                    gap: 4,
                    alignItems: 'center',
                    padding: '1px 4px',
                    borderBottom: '1px solid var(--ze-border, #e4e4e4)',
                    background:
                      selectedJob === job.id ? 'var(--ze-selected, #dbeafe)' : undefined,
                  }}
                  onClick={() => setSelectedJob(job.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') setSettingsJob(job.id);
                  }}
                >
                  <span
                    style={{ width: 30, textAlign: 'right', opacity: 0.7, cursor: 'default' }}
                    title={_('Double-click to edit this job')}
                    onClick={(e) => {
                      if (e.detail === 2) setSettingsJob(job.id);
                    }}
                  >
                    {i + 1}
                  </span>
                  <span
                    style={{ width: 36, fontSize: 11, opacity: 0.7 }}
                    onClick={(e) => {
                      if (e.detail === 2) setSettingsJob(job.id);
                    }}
                  >
                    {sourceOf(job.type)}
                  </span>
                  <div
                    style={{ flex: 1, minWidth: 0 }}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <TextCtrl
                      value={job.GetDescription(jobDefaultDescription(job.type))}
                      onChange={(v) => setJobset(setJobDescription(jobset, job.id, v))}
                      ariaLabel={_('Job description')}
                    />
                  </div>
                </div>
              ))}
            </div>
            <div style={{ ...buttonRowStyle, marginTop: 4 }}>
              <StdBitmapButton
                bitmap="small_plus"
                title={_('Add Job')}
                tooltip={null}
                onClick={() => setAddJobOpen(true)}
              />
              <StdBitmapButton
                bitmap="small_up"
                title={_('Move Up')}
                tooltip={null}
                disabled={selectedJob === null}
                onClick={() => selectedJob && setJobset(moveJob(jobset, selectedJob, -1))}
              />
              <StdBitmapButton
                bitmap="small_down"
                title={_('Move Down')}
                tooltip={null}
                disabled={selectedJob === null}
                onClick={() => selectedJob && setJobset(moveJob(jobset, selectedJob, 1))}
              />
              <div style={{ width: 20 }} />
              <StdBitmapButton
                bitmap="small_trash"
                title={_('Delete Job')}
                tooltip={null}
                disabled={selectedJob === null}
                onClick={() => {
                  if (!selectedJob) return;
                  setJobset(removeJob(jobset, selectedJob));
                  setSelectedJob(null);
                }}
              />
            </div>
          </StaticBox>
        </div>

        <div style={{ flex: 2, minWidth: 0 }}>
          <StaticBox label={_('Destinations')}>
            <div style={{ maxHeight: 340, overflow: 'auto' }}>
              {jobset.destinations.length === 0 && (
                <div style={{ padding: 8 }}>
                  <StaticText label={_('No destinations yet.')} />
                </div>
              )}
              {jobset.destinations.map((dest) => (
                <DestinationCard
                  key={dest.id}
                  destination={dest}
                  hasJobs={jobset.GetJobsForDestination(dest).length > 0}
                  result={run?.destinations.find((d) => d.id === dest.id)}
                  running={running}
                  onProperties={() => setDestProps(dest.id)}
                  onDelete={() => setJobset(removeDestination(jobset, dest.id))}
                  onGenerate={() => void doRun([dest.id])}
                  onOpenOutput={() => {
                    const result = run?.destinations.find((d) => d.id === dest.id);
                    for (const file of result?.files ?? []) download(file);
                  }}
                />
              ))}
            </div>
            <div style={{ ...buttonRowStyle, marginTop: 4 }}>
              <StdBitmapButton
                bitmap="small_plus"
                title={_('Add Destination')}
                tooltip={null}
                onClick={() => setAddDestOpen(true)}
              />
            </div>
          </StaticBox>
        </div>
      </div>

      {runError !== '' && <StaticText label={runError} />}

      <div style={{ display: 'flex', alignItems: 'center', marginTop: 8 }}>
        <div style={{ flex: 1 }} />
        <Button
          label={_('Save Jobset')}
          disabled={!onSave}
          onClick={() => onSave?.(jobsetText(jobset))}
        />
        <div style={{ width: 10 }} />
        <Button
          label={running ? _('Generating…') : _('Generate All Destinations')}
          disabled={running || !onRun}
          title={onRun ? undefined : _('This build has no engine server to run the batch on')}
          onClick={() => void doRun()}
        />
      </div>

      {addJobOpen && (
        <EdaListDialog
          title={_('Add New Job')}
          headers={[_('Job Types')]}
          listLabel={_('Select job type:')}
          rows={types.map((t) => ({ value: jobTypeLabel(t), cells: [jobTypeLabel(t)] }))}
          onResult={(value) => {
            setAddJobOpen(false);
            if (!value) return;
            const type = types.find((t) => jobTypeLabel(t) === value);
            if (!type) return;
            const id = newId();
            setJobset(addJob(jobset, type, id));
            setSelectedJob(id);
            setSettingsJob(id);
          }}
        />
      )}

      {addDestOpen && (
        <EdaListDialog
          title={_('Add New Destination')}
          headers={[_('Destination Types')]}
          listLabel={_('Select destination type:')}
          showFilter={false}
          rows={[
            { value: 'Folder', cells: ['Folder'] },
            { value: 'Archive', cells: ['Archive'] },
          ]}
          onResult={(value) => {
            setAddDestOpen(false);
            if (!value) return;
            setJobset(addDestination(jobset, value === 'Archive' ? 'archive' : 'folder', newId()));
          }}
        />
      )}

      {settingsJob &&
        (() => {
          const job = jobset.jobs.find((j) => j.id === settingsJob);
          if (!job) return null;
          return (
            <JobSettingsDialog
              job={job}
              onOK={(settings) => {
                setJobset(setJobSettings(jobset, job.id, settings));
                setSettingsJob(null);
              }}
              onClose={() => setSettingsJob(null)}
            />
          );
        })()}

      {destProps &&
        (() => {
          const dest = jobset.destinations.find((d) => d.id === destProps);
          if (!dest) return null;
          return (
            <DestinationDialog
              destination={dest}
              jobs={jobset.jobs}
              onOK={(patch) => {
                let next = setDestinationDescription(jobset, dest.id, patch.description);
                next = setDestinationPath(next, dest.id, patch.path);
                next = setDestinationOnly(next, dest.id, patch.only);
                setJobset(next);
                setDestProps(null);
              }}
              onClose={() => setDestProps(null)}
            />
          );
        })()}

      {runLogOpen && run && <RunLogDialog run={run} onClose={() => setRunLogOpen(false)} />}
    </DialogShim>
  );
}

/** `PANEL_DESTINATION`: one destination's card. */
function DestinationCard({
  destination,
  hasJobs,
  result,
  running,
  onProperties,
  onDelete,
  onGenerate,
  onOpenOutput,
}: {
  destination: JOBSET_DESTINATION;
  hasJobs: boolean;
  result?: JobsetRunDestination;
  running: boolean;
  onProperties: () => void;
  onDelete: () => void;
  onGenerate: () => void;
  onOpenOutput: () => void;
}): JSX.Element {
  return (
    <div style={cardStyle}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        <img src={KiBitmap(destinationBitmap(destination.type))} alt="" width={16} height={16} />
        <span style={{ fontWeight: 'bold', flex: 1 }}>{destination.GetDescription()}</span>
        {result && (
          <img
            src={KiBitmap(result.ok ? BITMAPS.checked_ok : BITMAPS.ercerr)}
            alt=""
            width={16}
            height={16}
            title={result.ok ? _('Last run successful') : _('Last run failed')}
          />
        )}
      </div>
      <div style={{ fontSize: 11, opacity: 0.8, margin: '2px 0 4px' }}>
        {middleEllipsis(destination.GetPathInfo())}
      </div>
      <div style={{ ...buttonRowStyle }}>
        <StdBitmapButton
          bitmap="config"
          title={_('Destination Properties')}
          tooltip={null}
          onClick={onProperties}
        />
        <StdBitmapButton
          bitmap="small_trash"
          title={_('Delete Destination')}
          tooltip={null}
          onClick={onDelete}
        />
        <div style={{ flex: 1 }} />
        <Button label={_('Generate')} disabled={running || !hasJobs} onClick={onGenerate} />
        <StdBitmapButton
          bitmap="small_new_window"
          title={_('Open Output')}
          tooltip={_('Download the last run’s files')}
          disabled={!result || result.files.length === 0}
          onClick={onOpenOutput}
        />
      </div>
    </div>
  );
}

/** The per-type settings dialog: the shared form plus the JSON escape hatch. */
function JobSettingsDialog({
  job,
  onOK,
  onClose,
}: {
  job: JOBSET_JOB;
  onOK: (aSettings: Record<string, unknown>) => void;
  onClose: () => void;
}): JSX.Element {
  const [settings, setSettings] = useState<Record<string, unknown>>(job.settings);
  const [advanced, setAdvanced] = useState(false);
  const [draft, setDraft] = useState(() => JSON.stringify(job.settings, null, 2));
  const [error, setError] = useState('');

  return (
    <DialogShim
      title={`${jobTypeLabel(job.type)} ${_('Settings')}`}
      onClose={onClose}
      style={{ width: 640, maxWidth: '94vw' }}
    >
      <JobSettingsForm key={job.id} type={job.type} settings={settings} onChange={setSettings} />
      <div style={{ ...buttonRowStyle, marginTop: 6 }}>
        <Button
          label={advanced ? _('Hide JSON') : _('Advanced (JSON)')}
          exactFit
          onClick={() => {
            setAdvanced(!advanced);
            setDraft(JSON.stringify(settings, null, 2));
          }}
        />
      </div>
      {advanced && (
        <>
          <TextCtrl
            value={draft}
            multiLine
            onChange={setDraft}
            ariaLabel={_('Job settings JSON')}
          />
          <div style={{ ...buttonRowStyle, marginTop: 4 }}>
            <Button
              label={_('Apply JSON')}
              onClick={() => {
                try {
                  setSettings(JSON.parse(draft) as Record<string, unknown>);
                  setError('');
                } catch (e) {
                  setError(e instanceof Error ? e.message : String(e));
                }
              }}
            />
            {error !== '' && <StaticText label={error} />}
          </div>
        </>
      )}
      <div className="ze-modal-footer">
        <Button label={_('OK')} isDefault onClick={() => onOK(settings)} />
        <Button label={_('Cancel')} onClick={onClose} />
      </div>
    </DialogShim>
  );
}

/** `DIALOG_DESTINATION`: Description / Format / Destination path / Include jobs. */
function DestinationDialog({
  destination,
  jobs,
  onOK,
  onClose,
}: {
  destination: JOBSET_DESTINATION;
  jobs: readonly JOBSET_JOB[];
  onOK: (aPatch: { description: string; path: string; only: string[] }) => void;
  onClose: () => void;
}): JSX.Element {
  const [description, setDescription] = useState(destination.GetDescription());
  const [path, setPath] = useState(destination.GetPathInfo());
  const [only, setOnly] = useState<string[]>(destination.only);
  const [error, setError] = useState('');
  const isArchive = destination.type === 'archive';

  const included = (aId: string): boolean => only.length === 0 || only.includes(aId);

  const toggle = (aId: string): void => {
    setOnly((prev) => {
      const current = prev.length === 0 ? jobs.map((j) => j.id) : prev;

      if (current.includes(aId)) {
        const next = current.filter((id) => id !== aId);
        // An empty list means "every job", so unchecking the last one would flip
        // the destination back to all of them. Keep the last one checked.
        return next.length === 0 ? current : next;
      }

      return [...current, aId];
    });
  };

  return (
    <DialogShim
      title={`${destination.GetDefaultDescription()} ${_('Destination')}`}
      onClose={onClose}
      style={{ width: 560, maxWidth: '94vw' }}
    >
      <div style={rowStyle}>
        <div style={labelStyle}>
          <StaticText label={_('Description:')} />
        </div>
        <div style={{ flex: 1 }}>
          <TextCtrl value={description} onChange={setDescription} ariaLabel={_('Description')} />
        </div>
      </div>

      {isArchive && (
        <div style={rowStyle}>
          <div style={labelStyle}>
            <StaticText label={_('Format:')} />
          </div>
          <Choice ariaLabel={_('Format')} choices={['zip']} choice={{ value: 0, onChange: () => {} }} />
        </div>
      )}

      <div style={rowStyle}>
        <div style={labelStyle}>
          <StaticText label={_('Destination path:')} />
        </div>
        <div style={{ flex: 1 }}>
          <TextCtrl value={path} onChange={setPath} ariaLabel={_('Destination path')} />
        </div>
      </div>

      <div style={{ ...rowStyle, alignItems: 'flex-start' }}>
        <div style={labelStyle}>
          <StaticText label={_('Include jobs:')} />
        </div>
        <div style={{ flex: 1, maxHeight: 200, overflow: 'auto', border: '1px solid var(--ze-border, #d6d6d6)' }}>
          {jobs.map((job) => (
            <CheckBox
              key={job.id}
              label={`${job.GetDescription(jobDefaultDescription(job.type))} (${job.type})`}
              checked={included(job.id)}
              onChange={() => toggle(job.id)}
            />
          ))}
        </div>
      </div>

      {error !== '' && <StaticText label={error} />}

      <div className="ze-modal-footer">
        <Button
          label={_('OK')}
          isDefault
          onClick={() => {
            if (path.trim() === '') {
              setError(_('Output path cannot be empty'));
              return;
            }
            const all = only.length === 0 || only.length === jobs.length;
            onOK({ description: description.trim(), path: path.trim(), only: all ? [] : only });
          }}
        />
        <Button label={_('Cancel')} onClick={onClose} />
      </div>
    </DialogShim>
  );
}

/** `DIALOG_JOBSET_RUN_LOG`: what a run did, per destination. */
function RunLogDialog({ run, onClose }: { run: JobsetRunView; onClose: () => void }): JSX.Element {
  const [selected, setSelected] = useState<string | null>(run.destinations[0]?.id ?? null);
  const destination =
    run.destinations.find((d) => d.id === selected) ?? run.destinations[0] ?? null;

  const log = (aDestination: JobsetRunDestination): string => {
    const lines: string[] = [];
    for (const job of aDestination.jobs) {
      lines.push(`${job.ok ? 'ok  ' : 'FAIL'} ${job.type}`);
      for (const message of job.messages) lines.push(`     ${message}`);
    }
    for (const error of aDestination.errors) lines.push(`error: ${error}`);
    for (const file of aDestination.files) lines.push(`file: ${file.name}`);
    return lines.length === 0 ? _('No output messages') : lines.join('\n');
  };

  return (
    <DialogShim
      title={_('Jobset Run Log')}
      onClose={onClose}
      style={{ width: 760, maxWidth: '96vw' }}
    >
      {run.problems.length > 0 && (
        <div style={{ color: 'var(--ze-error, #c33)', marginBottom: 6 }}>
          {run.problems.map((p) => (
            <div key={p.path}>
              {p.path}: {p.message}
            </div>
          ))}
        </div>
      )}
      <div style={{ display: 'flex', gap: 10 }}>
        <div
          style={{
            flex: 1,
            maxHeight: 320,
            overflow: 'auto',
            border: '1px solid var(--ze-border, #d6d6d6)',
          }}
        >
          {run.destinations.map((d) => (
            <div
              key={d.id}
              style={{
                display: 'flex',
                gap: 8,
                padding: '3px 6px',
                cursor: 'pointer',
                background: d.id === selected ? 'var(--ze-selected, #dbeafe)' : undefined,
              }}
              onClick={() => setSelected(d.id)}
            >
              <span style={{ flex: 1 }}>{`${d.description} (${d.type})`}</span>
              <span>{d.ok ? _('ok') : _('failed')}</span>
            </div>
          ))}
        </div>
        <pre
          style={{
            flex: 1,
            maxHeight: 320,
            overflow: 'auto',
            margin: 0,
            padding: 8,
            fontSize: 12,
            whiteSpace: 'pre-wrap',
          }}
        >
          {destination ? log(destination) : _('No output messages')}
        </pre>
      </div>
      <div className="ze-modal-footer">
        <Button label={_('OK')} isDefault onClick={onClose} />
      </div>
    </DialogShim>
  );
}
