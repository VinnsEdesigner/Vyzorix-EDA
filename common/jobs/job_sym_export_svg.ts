// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * JOB_SYM_EXPORT_SVG (`common/jobs/job_sym_export_svg.h/.cpp`): the symbol
 * editor's SVG export.
 *
 * The fields are CLI arguments upstream, not parameters. They are parameters
 * here so `RunJob` can pass them; the type is `cliOnly`, so no `.kicad_jobset`
 * ever carries them.
 */
import { JOB, JobParam } from './job.js';

export class JOB_SYM_EXPORT_SVG extends JOB {
  libraryPath = '';
  symbol = '';
  outputDirectory = '';
  colorTheme = '';
  blackAndWhite = false;
  includeHiddenPins = false;
  includeHiddenFields = false;

  constructor() {
    // `JOB( "symsvg", true )`.
    super('symsvg', true);

    // Upstream sets these from the command line and does not serialise them.
    // They are parameters here so `RunJob` — this engine's command surface — can
    // pass them; the type is `cliOnly`, so no `.kicad_jobset` ever carries them.
    const p = <T>(aPath: string, aGet: () => T, aSet: (v: T) => void, aDefault: T): void => {
      this.params.push(new JobParam<T>(aPath, aGet, aSet, aDefault) as JobParam<unknown>);
    };

    p(
      'symbol',
      () => this.symbol,
      (v) => {
        this.symbol = v;
      },
      '',
    );
    p(
      'color_theme',
      () => this.colorTheme,
      (v) => {
        this.colorTheme = v;
      },
      '',
    );
    p(
      'black_and_white',
      () => this.blackAndWhite,
      (v) => {
        this.blackAndWhite = v;
      },
      false,
    );
    p(
      'include_hidden_pins',
      () => this.includeHiddenPins,
      (v) => {
        this.includeHiddenPins = v;
      },
      false,
    );
    p(
      'include_hidden_fields',
      () => this.includeHiddenFields,
      (v) => {
        this.includeHiddenFields = v;
      },
      false,
    );
  }

  /** Upstream inherits `JOB::GetDefaultDescription`, which is empty. */
  override GetDefaultDescription(): string {
    return '';
  }
}
