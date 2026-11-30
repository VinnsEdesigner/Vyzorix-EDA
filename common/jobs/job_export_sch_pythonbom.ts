// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * JOB_EXPORT_SCH_PYTHONBOM (`common/jobs/job_export_sch_pythonbom.h/.cpp`): the
 * BOM a project's own Python script reads. `m_filename` is the script the CLI
 * names, not a parameter.
 *
 * Despite the name, `JobExportPythonBom` never runs Python: it writes the XML
 * netlist with `GNL_OPT_BOM` to `<schematic>-bom.xml`
 * (`eeschema_jobs_handler.cpp:895-963`). The engine's executor does the same.
 */
import { JOB } from './job.js';

export class JOB_EXPORT_SCH_PYTHONBOM extends JOB {
  /** The Python BOM script the CLI was pointed at (not serialised). */
  filename = '';

  constructor() {
    // `JOB( "pythonbom", false )`.
    super('pythonbom', false);
  }

  /** `JOB_EXPORT_SCH_PYTHONBOM::GetDefaultDescription`. */
  override GetDefaultDescription(): string {
    return 'Schematic PythonBOM export';
  }
}
