// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * `JOB::GetParams` / `SetParam`: the declarative parameters a settings form
 * reads and writes, one at a time, without resetting the others.
 */
import { describe, expect, it } from 'vitest';
import { JOB_EXPORT_PCB_POS } from '@vyzorix/common/jobs/job_export_pcb_pos.js';
import { JOB_EXPORT_SCH_BOM } from '@vyzorix/common/jobs/job_export_sch_bom.js';

describe('JOB::GetParams', () => {
  it('reports each parameter with its value and its default', () => {
    const job = new JOB_EXPORT_PCB_POS();
    job.FromJson({ side: 'front' });

    const side = job.GetParams().find((p) => p.jsonPath === 'side');
    expect(side?.value).toBe('front');
    // The default is the constructor's, not the value the file set.
    expect(side?.defaultValue).toBe('both');

    // The base JOB keys are parameters too, so a form can edit them.
    expect(job.GetParams().some((p) => p.jsonPath === 'output_filename')).toBe(true);
  });
});

describe('JOB::SetParam', () => {
  it('writes one parameter and leaves the rest alone', () => {
    const job = new JOB_EXPORT_PCB_POS();
    job.FromJson({ units: 'in' });

    expect(job.SetParam('side', 'back')).toBe(true);
    expect(job.ToJson().side).toBe('back');
    expect(job.ToJson().units).toBe('in');
  });

  it('writes a list parameter', () => {
    const job = new JOB_EXPORT_SCH_BOM();
    expect(job.SetParam('fields_ordered', ['Reference', 'Value'])).toBe(true);
    expect(job.ToJson().fields_ordered).toEqual(['Reference', 'Value']);
  });

  it('refuses a path the job does not declare', () => {
    expect(new JOB_EXPORT_PCB_POS().SetParam('not_a_param', 1)).toBe(false);
  });
});
