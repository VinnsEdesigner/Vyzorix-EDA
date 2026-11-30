// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * JOB_EXPORT_SCH_NETLIST (`common/jobs/job_export_sch_netlist.h/.cpp`): the
 * netlist job — one format, the SPICE switches, and the variants to export.
 *
 * The `FORMAT` enum serialises by name (`kicad`, `xml`, …), and the description
 * names the format (`Export KiCad netlist`), both pinned to the `NLOHMANN_JSON_
 * SERIALIZE_ENUM` and the lookup table beside the constructor.
 */
import { JOB, JobParam, JobParamList } from './job.js';

/** `JOB_EXPORT_SCH_NETLIST::FORMAT`, serialised as the lower-case name. */
export type JOB_SCH_NETLIST_FORMAT =
  | 'kicad'
  | 'xml'
  | 'orcadpcb2'
  | 'cadstar'
  | 'spice'
  | 'spicemodel'
  | 'pads'
  | 'allegro';

/** The display name each format carries in the default description. */
const FORMAT_NAMES: Readonly<Record<JOB_SCH_NETLIST_FORMAT, string>> = {
  kicad: 'KiCad',
  xml: 'XML',
  orcadpcb2: 'OrcadPCB2',
  cadstar: 'CadStar',
  spice: 'SPICE',
  spicemodel: 'SPICE Model',
  pads: 'PADS',
  allegro: 'Allegro',
};

export class JOB_EXPORT_SCH_NETLIST extends JOB {
  format: JOB_SCH_NETLIST_FORMAT = 'kicad';

  spiceSaveAllVoltages = false;
  spiceSaveAllCurrents = false;
  spiceSaveAllDissipations = false;
  spiceSaveAllEvents = false;

  /** Variant names to export. Empty means the default variant only. */
  variantNames: string[] = [];

  constructor() {
    super('netlist', false);

    const p = <T>(aPath: string, aGet: () => T, aSet: (v: T) => void, aDefault: T): void => {
      this.params.push(new JobParam<T>(aPath, aGet, aSet, aDefault) as JobParam<unknown>);
    };

    p(
      'format',
      () => this.format,
      (v) => {
        this.format = v;
      },
      'kicad' as JOB_SCH_NETLIST_FORMAT,
    );
    p(
      'spice.save_all_voltages',
      () => this.spiceSaveAllVoltages,
      (v) => {
        this.spiceSaveAllVoltages = v;
      },
      false,
    );
    p(
      'spice.save_all_currents',
      () => this.spiceSaveAllCurrents,
      (v) => {
        this.spiceSaveAllCurrents = v;
      },
      false,
    );
    p(
      'spice.save_all_events',
      () => this.spiceSaveAllEvents,
      (v) => {
        this.spiceSaveAllEvents = v;
      },
      false,
    );
    p(
      'spice.save_all_dissipations',
      () => this.spiceSaveAllDissipations,
      (v) => {
        this.spiceSaveAllDissipations = v;
      },
      false,
    );
    this.params.push(
      new JobParamList<string>(
        'variant_names',
        () => this.variantNames,
        (v) => {
          this.variantNames = v;
        },
        [],
      ) as JobParamList<unknown>,
    );
  }

  /** `JOB_EXPORT_SCH_NETLIST::GetFormatNameMap`. */
  static GetFormatName(aFormat: JOB_SCH_NETLIST_FORMAT): string {
    return FORMAT_NAMES[aFormat] ?? aFormat;
  }

  /** `JOB_EXPORT_SCH_NETLIST::GetDefaultDescription`: `Export <name> netlist`. */
  override GetDefaultDescription(): string {
    return `Export ${JOB_EXPORT_SCH_NETLIST.GetFormatName(this.format)} netlist`;
  }
}
