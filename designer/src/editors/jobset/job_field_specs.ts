// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * The per-type settings controls: which parameters are enums, and what they
 * accept.
 *
 * A job declares its settings as `JOB_PARAM`s, so a form can be built from the
 * job itself. What a form cannot know is that `side` is one of three strings
 * and `format` is one of a small set — that is the enum's data, and this table
 * is where it lives. The values are the ones each job serialises (the
 * `NLOHMANN_JSON_SERIALIZE_ENUM` tables in the pinned `common/jobs/*.cpp`); a
 * parameter not named here is rendered from its value's own type.
 *
 * This is the data half of `DIALOG_PLOT`, `DIALOG_EXPORT_NETLIST`,
 * `DIALOG_ERC_JOB_CONFIG` and the rest; the layout is the shared form, not a
 * copy of each dialog.
 */
import { JOB_EXPORT_PCB_POS } from '@vyzorix/common/jobs/job_export_pcb_pos.js';

/** One choice a setting accepts. `label` is shown; absent means the raw value. */
export interface JOB_FIELD_CHOICE {
  value: string | number;
  label?: string;
}

/** What a form needs to know about one setting beyond its value. */
export interface JOB_FIELD_SPEC {
  /** The dialog's own wording for this setting; absent means its JSON key. */
  label?: string;
  choices?: readonly JOB_FIELD_CHOICE[];
}

const raw = (...aValues: string[]): JOB_FIELD_CHOICE[] => aValues.map((value) => ({ value }));

/**
 * `JOB_EXPORT_PCB_POS::FORMAT` (`job_export_pcb_pos.cpp`): the enum names are
 * ASCII, CSV and GERBER; the serialised value is the index.
 */
const POS_FORMAT: JOB_FIELD_CHOICE[] = [
  { value: JOB_EXPORT_PCB_POS.FORMAT.ASCII, label: 'ASCII' },
  { value: JOB_EXPORT_PCB_POS.FORMAT.CSV, label: 'CSV' },
  { value: JOB_EXPORT_PCB_POS.FORMAT.GERBER, label: 'GERBER' },
];

/** `JOB_DRILL_MARKS` (`job_export_pcb_plot.h`), serialised as `none`/`small`/`full`. */
const DRILL_SHAPE = raw('none', 'small', 'full');

/** `DIALOG_GEN_FOOTPRINT_POSITION`'s labels (`dialog_gen_footprint_position_file_base.cpp`). */
const POS: Record<string, JOB_FIELD_SPEC> = {
  side: { choices: raw(...Object.values(JOB_EXPORT_PCB_POS.SIDE)) },
  units: { label: 'Units:', choices: raw(...Object.values(JOB_EXPORT_PCB_POS.UNITS)) },
  format: { label: 'Format:', choices: POS_FORMAT },
  output_dir: { label: 'Output directory:' },
  smd_only: { label: 'Include only SMD footprints' },
  exclude_footprints_with_th: { label: 'Exclude all footprints with through hole pads' },
  exclude_dnp: { label: 'Exclude all footprints with the Do Not Populate flag set' },
  exclude_bom: { label: 'Exclude all footprints with the Exclude from BOM flag set' },
  single_file: { label: 'Generate single file with both front and back positions' },
  gerber_board_edge: { label: 'Include board edge layer' },
  use_drill_place_file_origin: { label: 'Use drill/place file origin' },
  negate_bottom_x: { label: 'Use negative X coordinates for footprints on bottom layer' },
  variant: { label: 'Design variant:' },
};

/** `DIALOG_GENDRILL`'s labels (`pcbnew/dialogs/dialog_gendrill_base.cpp`). */
const DRILL: Record<string, JOB_FIELD_SPEC> = {
  format: { label: 'Format', choices: raw('excellon', 'gerber') },
  drill_origin: { label: 'Origin:', choices: raw('abs', 'plot') },
  units: { label: 'Units:', choices: raw('mm', 'in') },
  zero_format: {
    label: 'Zeros:',
    choices: raw('decimal', 'surpress_leading', 'surpress_trailing', 'keep_zeros'),
  },
  map_format: { label: 'Generate map:', choices: raw('dxf', 'gerberx2', 'pdf', 'postscript', 'svg') },
  generate_map: { label: 'Generate map:' },
  generate_tenting: { label: 'Generate tenting layers' },
  'excellon.mirror_y': { label: 'Mirror Y axis' },
  'excellon.minimal_header': { label: 'Minimal header' },
  'excellon.combine_pth_npth': { label: 'PTH and NPTH in single file' },
  'excellon.oval_drill_route': { label: 'Use alternate drill mode for oval holes' },
  gerber_precision: { label: 'Precision:' },
  generate_report: { label: 'Generate Report File...' },
  output_dir: { label: 'Output folder:' },
};

const THREE_D: Record<string, JOB_FIELD_SPEC> = {
  format: { choices: raw('vrml', 'step', 'stpz', 'brep', 'xao', 'glb') },
  vrml_units: { choices: raw('in', 'm', 'mm', 'tenths') },
};

/** `DIALOG_BOARD_STATS_JOB`'s labels (`pcbnew/dialogs/dialog_board_stats_job_base.cpp`). */
const STATS: Record<string, JOB_FIELD_SPEC> = {
  units: { label: 'Units:', choices: raw('mm', 'in') },
  output_format: { label: 'Format:', choices: raw('report', 'json') },
  output_filename: { label: 'Output file:' },
  exclude_footprints_without_pads: { label: 'Exclude footprints with no pads' },
  subtract_holes_from_board: { label: 'Subtract holes from board area' },
  subtract_holes_from_copper: { label: 'Subtract holes from copper areas' },
};

/**
 * `JOB_EXPORT_SCH_NETLIST::FORMAT` (`job_export_sch_netlist.cpp`) and the SPICE
 * switches (`dialog_export_netlist.cpp`). The format choice has no label of its
 * own upstream; its pages carry the descriptions.
 */
const NETLIST: Record<string, JOB_FIELD_SPEC> = {
  format: {
    choices: raw('kicad', 'xml', 'orcadpcb2', 'cadstar', 'spice', 'spicemodel', 'pads', 'allegro'),
  },
  'spice.save_all_voltages': { label: 'Save all voltages' },
  'spice.save_all_currents': { label: 'Save all currents' },
  'spice.save_all_dissipations': { label: 'Save all power dissipations' },
  'spice.save_all_events': { label: 'Save all digital event data' },
};

/** `JOB_RC::UNITS` and `OUTPUT_FORMAT` (`job_rc.cpp`), and `DIALOG_RC_JOB`'s labels. */
const ERC: Record<string, JOB_FIELD_SPEC> = {
  units: { choices: raw('mm', 'in', 'mils') },
  format: { label: 'Format:', choices: raw('report', 'json') },
  severity: { label: 'Include:' },
  output_filename: { label: 'Output file:' },
  fail_on_error: { label: 'Report job failure when violations present' },
};

const PCB_SVG: Record<string, JOB_FIELD_SPEC> = {
  gen_mode: { label: 'Output mode:', choices: raw('single', 'multi') },
  drill_shape: { label: 'Drill marks:', choices: DRILL_SHAPE },
};

const PCB_PDF: Record<string, JOB_FIELD_SPEC> = {
  pdf_gen_mode: {
    label: 'Output mode:',
    choices: raw('all-layers-one-file', 'all-layers-separate-files', 'one-page-per-layer-one-file'),
  },
  drill_shape: { label: 'Drill marks:', choices: DRILL_SHAPE },
};

const PCB_PS_DXF: Record<string, JOB_FIELD_SPEC> = {
  gen_mode: { label: 'Output mode:', choices: raw('multi', 'single') },
  drill_shape: { label: 'Drill marks:', choices: DRILL_SHAPE },
};

/**
 * `DIALOG_PLOT`'s labels (`pcbnew/dialogs/dialog_plot_base.cpp`), shared by
 * every job that inherits `JOB_EXPORT_PCB_PLOT`.
 */
const PCB_PLOT: Record<string, JOB_FIELD_SPEC> = {
  layers: { label: 'Include Layers' },
  mirror: { label: 'Mirrored plot' },
  black_and_white: { label: 'Black and white' },
  negative: { label: 'Negative plot' },
  scale: { label: 'Scaling:' },
  plot_drawing_sheet: { label: 'Plot drawing sheet' },
  plot_pad_numbers: { label: 'Include pad numbers' },
  drill_shape: { label: 'Drill marks:', choices: DRILL_SHAPE },
  use_drill_origin: { label: 'Use drill/place file origin' },
  check_zones_before_plot: { label: 'Check zone fills before plotting' },
  subtract_solder_mask_from_silk: { label: 'Subtract soldermask from silkscreen' },
  sketch_pads_on_fab_layers: { label: 'Sketch pads on fabrication layers' },
  hide_dnp_footprints_on_fab_layers: {
    label: 'Hide or cross-out DNP footprints on fabrication layers',
  },
  disable_aperture_macros: { label: 'Disable aperture macros (not recommended)' },
  include_netlist_attributes: { label: 'Include netlist attributes' },
  use_protel_file_extension: { label: 'Use Protel filename extensions' },
  use_x2_format: { label: 'Use extended X2 format (recommended)' },
  precision: { label: 'Precision:' },
  output_dir: { label: 'Output directory:' },
  color_theme: { label: 'Color theme:' },
  variant: { label: 'Design variant:' },
};

/**
 * `DIALOG_PLOT_SCHEMATIC`'s labels
 * (`eeschema/dialogs/dialog_plot_schematic_base.cpp`).
 */
const SCH_PLOT_LABELS: Record<string, JOB_FIELD_SPEC> = {
  format: { label: 'Output Format', choices: raw('pdf', 'svg', 'post', 'dxf', 'hpgl') },
  page_size: { label: 'Page size:', choices: raw('auto', 'A4', 'A') },
  plot_drawing_sheet: { label: 'Plot drawing sheet' },
  black_and_white: { label: 'Black and White' },
  use_background_color: { label: 'Plot background color' },
  min_pen_width: { label: 'Minimum line width:' },
  pdf_property_popups: { label: 'Generate property popups' },
  pdf_hierarchical_links: { label: 'Generate clickable links for hierarchical elements' },
  pdf_metadata: { label: 'Generate metadata from AUTHOR && SUBJECT variables' },
  color_theme: { label: 'Color theme:' },
  variant_name: { label: 'Design variant:' },
  output_dir: { label: 'Output directory:' },
};

/** `DIALOG_SYMBOL_FIELDS_TABLE`'s labels (`dialog_symbol_fields_table_base.cpp`). */
const BOM: Record<string, JOB_FIELD_SPEC> = {
  field_delimiter: { label: 'Field delimiter:' },
  string_delimiter: { label: 'String delimiter:' },
  ref_delimiter: { label: 'Reference delimiter:' },
  ref_range_delimiter: { label: 'Range delimiter:' },
  keep_tabs: { label: 'Keep tabs' },
  keep_line_breaks: { label: 'Keep line breaks' },
  group_symbols: { label: 'Group symbols' },
  output_filename: { label: 'Output file:' },
  bom_preset_name: { label: 'View presets:' },
  bom_format_preset_name: { label: 'Format presets:' },
  fields_group_by: { label: 'Group By' },
  fields_ordered: { label: 'Field' },
  variant_names: { label: 'Schematic variants:' },
};

const BY_TYPE: Readonly<Record<string, Record<string, JOB_FIELD_SPEC>>> = {
  pcb_export_pos: POS,
  pcb_export_drill: DRILL,
  pcb_export_3d: THREE_D,
  pcb_export_stats: STATS,
  sch_export_bom: BOM,
  sch_export_netlist: NETLIST,
  sch_export_plot_pdf: SCH_PLOT_LABELS,
  sch_export_plot_svg: SCH_PLOT_LABELS,
  sch_export_plot_ps: SCH_PLOT_LABELS,
  sch_export_plot_dxf: SCH_PLOT_LABELS,
  sch_export_plot_hpgl: SCH_PLOT_LABELS,
  sch_erc: ERC,
  pcb_export_svg: { ...PCB_PLOT, ...PCB_SVG },
  pcb_export_pdf: { ...PCB_PLOT, ...PCB_PDF },
  pcb_export_ps: { ...PCB_PLOT, ...PCB_PS_DXF },
  pcb_export_dxf: { ...PCB_PLOT, ...PCB_PS_DXF },
  pcb_export_gerbers: PCB_PLOT,
  pcb_export_gerber: PCB_PLOT,
  pcb_export_hpgl: PCB_PLOT,
};

/** The control metadata for one setting, or undefined when it is a free value. */
export function jobFieldSpec(aType: string, aJsonPath: string): JOB_FIELD_SPEC | undefined {
  return BY_TYPE[aType]?.[aJsonPath];
}
