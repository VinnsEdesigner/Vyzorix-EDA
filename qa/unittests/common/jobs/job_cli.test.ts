// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * The `kicad-cli` command jobs: `fp_export_svg`, `fp_upgrade`, `sym_export_svg`,
 * `sym_upgrade`, `upgrade` (schematic) and `pythonbom`.
 *
 * None of these has a `REGISTER_JOB` at tag 10.0.6, so none is a jobset type.
 * The registry marks them `cliOnly`: `RunJob` can run them by name, a jobset
 * refuses them. This pins that split, the constructor defaults, and the fact
 * that the footprint SVG job is the board plot job with the SVG format.
 */
import { describe, expect, it } from 'vitest';
import { JOB_FP_EXPORT_SVG } from '@vyzorix/common/jobs/job_fp_export_svg.js';
import { JOB_FP_UPGRADE } from '@vyzorix/common/jobs/job_fp_upgrade.js';
import { JOB_SYM_EXPORT_SVG } from '@vyzorix/common/jobs/job_sym_export_svg.js';
import { JOB_SYM_UPGRADE } from '@vyzorix/common/jobs/job_sym_upgrade.js';
import { JOB_SCH_UPGRADE } from '@vyzorix/common/jobs/job_sch_upgrade.js';
import { JOB_EXPORT_SCH_PYTHONBOM } from '@vyzorix/common/jobs/job_export_sch_pythonbom.js';
import { JOB_REGISTRY } from '@vyzorix/common/jobs/job_registry.js';
import { parseJobset } from '@vyzorix/common/jobs/jobset.js';
import { runJobset } from '@vyzorix/common/jobs/jobset_run.js';

describe('the command job classes', () => {
  it('fp_export_svg is the board plot job with the SVG format', () => {
    const job = new JOB_FP_EXPORT_SVG();

    expect(job.GetType()).toBe('fpsvg');
    expect(job.plotFormat).toBe('svg');
    // `JOB_EXPORT_PCB_PLOT( SVG, "fpsvg", true )`: a directory of SVGs.
    expect(job.outputPathIsDirectory).toBe(true);

    // `job_fp_export_svg.cpp:30-36`.
    expect(job.blackAndWhite).toBe(false);
    expect(job.sketchPadsOnFabLayers).toBe(false);
    expect(job.hideDNPFPsOnFabLayers).toBe(false);
    expect(job.sketchDNPFPsOnFabLayers).toBe(true);
    expect(job.crossoutDNPFPsOnFabLayers).toBe(true);

    const json = job.ToJson();
    expect(json.format).toBe('svg');
    expect(json.description).toBe('');
    expect(json.output_dir).toBe('');
  });

  it('the upgrades and the symbol export carry only the base keys', () => {
    const cases = [
      [new JOB_FP_UPGRADE(), 'fpupgrade', true],
      [new JOB_SYM_EXPORT_SVG(), 'symsvg', true],
      [new JOB_SYM_UPGRADE(), 'symupgrade', false],
      [new JOB_SCH_UPGRADE(), 'upgrade', false],
      [new JOB_EXPORT_SCH_PYTHONBOM(), 'pythonbom', false],
    ] as const;

    for (const [job, type, isDirectory] of cases) {
      expect(job.GetType()).toBe(type);
      expect(job.outputPathIsDirectory).toBe(isDirectory);

      const json = job.ToJson();
      // No parameters of their own: description and the output path, only.
      expect(Object.keys(json).sort()).toEqual(
        (isDirectory ? ['description', 'output_dir'] : ['description', 'output_filename']).sort(),
      );
    }

    expect(new JOB_EXPORT_SCH_PYTHONBOM().GetDefaultDescription()).toBe('Schematic PythonBOM export');
    expect(new JOB_FP_UPGRADE().GetDefaultDescription()).toBe('');
  });
});

describe('the registry marks them cli-only', () => {
  const CLI = [
    ['fp_export_svg', 'footprint'],
    ['fp_upgrade', 'footprint'],
    ['sym_export_svg', 'symbol'],
    ['sym_upgrade', 'symbol'],
    ['upgrade', 'schematic'],
    ['pythonbom', 'schematic'],
  ] as const;

  it('knows each one, with the document it needs', () => {
    for (const [name, kind] of CLI) {
      expect(JOB_REGISTRY.GetKnownTypes()).toContain(name);
      expect(JOB_REGISTRY.IsCliOnly(name)).toBe(true);
      expect(JOB_REGISTRY.GetDocumentKind(name)).toBe(kind);
    }
  });

  it('leaves them out of the jobset panel list', () => {
    const jobsetTypes = JOB_REGISTRY.GetJobsetTypes();
    for (const [name] of CLI) expect(jobsetTypes).not.toContain(name);
    // The registered jobset types are still there.
    expect(jobsetTypes).toContain('pcb_export_pos');
    expect(jobsetTypes).toContain('sch_export_bom');
    // A deprecated entry is hidden too.
    expect(jobsetTypes).not.toContain('sch_export_plot_hpgl');
  });

  it('refuses a command inside a jobset, and says how to run it', () => {
    const text = JSON.stringify({
      meta: { version: 1 },
      jobs: [{ id: 'f', type: 'fp_export_svg', description: '', settings: {} }],
      outputs: [{ id: 'o', type: 'folder', only: [], output_path: '/tmp/x' }],
    });

    const { jobset } = parseJobset(text, 'x.kicad_jobset');
    const [destination] = runJobset(jobset, {
      executors: new Map([['fpsvg', () => ({ ok: true, messages: [] })]]),
      documentKind: 'footprint',
    });

    expect(destination!.jobs[0]!.ok).toBe(false);
    expect(destination!.jobs[0]!.messages.join(' ')).toMatch(/kicad-cli command, not a jobset job/);
  });
});
