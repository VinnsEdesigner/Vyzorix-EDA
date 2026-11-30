// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * A symbol library's SVG copies, as `kicad-cli sym export svg` writes them.
 *
 * The counterpart is `EESCHEMA_JOBS_HANDLER::doSymExportSvg`
 * (`eeschema_jobs_handler.cpp:967-1080`): one file per unit and body style, the
 * page fitted to the symbol's own bounding box times 1.2, the draw items and
 * then the fields plotted twice — background first, then foreground — so a
 * filled shape's fill and its outline both land.
 *
 * The plotter is the same `SVG_PLOTTER` the symbol editor's own export uses
 * (`symbol_editor_plotter.ts`), and the symbol's `Plot`/`PlotFields` are the
 * ported `LIB_SYMBOL` methods, so this file is wiring, not a second renderer.
 */
import { PAGE_INFO, PAGE_SIZE_TYPE } from '@vyzorix/common/page_info.js';
import { SVG_PLOTTER } from '@vyzorix/common/plotters/SVG_plotter.js';
import { schIUScale } from '@vyzorix/common/eda_units.js';
import type { COLOR_SETTINGS } from '@vyzorix/common/settings/color_settings.js';
import type { LIB_SYMBOL } from '../lib_symbol.js';
import { SCH_PLOT_OPTS } from '../sch_plotter.js';
import { SCH_RENDER_SETTINGS } from '../sch_render_settings.js';
import { defaultPlotTheme, type ExportedFile } from './sch_exports.js';

/** What the caller may vary. */
export interface SymbolSvgOptions {
  /** Colour (false = black and white). */
  color?: boolean;
  /** Draw hidden pins, as the symbol editor's own export can. */
  includeHiddenPins?: boolean;
  /** Include hidden fields in the fitted page and the plot. */
  includeHiddenFields?: boolean;
  /** A theme by file name; unset is the built-in default. */
  theme?: string;
}

/**
 * `wxFileName::GetForbiddenChars( wxPATH_DOS )` (`filename.cpp:3316`). Upstream
 * replaces these with a space in the file name whatever the host, so a symbol
 * called `A/B` cannot escape the output directory.
 */
const FORBIDDEN = ['<', '>', ':', '"', '/', '\\', '|', '?', '*'];

/** The file name one unit/body-style pair gets (`doSymExportSvg:996-1014`). */
function symbolFileName(aSymbol: LIB_SYMBOL, aUnit: number, aBodyStyle: number): string {
  let name = aSymbol.GetName();
  for (const c of FORBIDDEN) name = name.replaceAll(c, ' ');

  // Every unit gets its number, even a single-unit symbol, so the pattern is
  // uniform and `sym` unit 2 cannot alias `sym_unit2` unit 1.
  name += `_unit${aUnit}`;

  if (aSymbol.HasDeMorganBodyStyles()) {
    if (aBodyStyle === 2) name += '_demorgan';
  } else if (aBodyStyle <= aSymbol.GetBodyStyleNames().length) {
    name += `_${aSymbol.GetBodyStyleNames()[aBodyStyle - 1]!.toLowerCase()}`;
  }

  return `${name}.svg`;
}

/**
 * The symbol's SVG files, one per unit and body style.
 *
 * A derived symbol draws its parent's items, so the draw items come from
 * `GetRootSymbol()` while the fields come from the symbol itself — exactly the
 * split `doSymExportSvg` makes.
 */
export function exportSymbolSvg(
  aSymbol: LIB_SYMBOL,
  aOptions: SymbolSvgOptions = {},
  aTheme: COLOR_SETTINGS = defaultPlotTheme(),
): ExportedFile[] {
  const renderSettings = new SCH_RENDER_SETTINGS();
  renderSettings.LoadColors(aTheme);
  renderSettings.m_ShowHiddenPins = aOptions.includeHiddenPins ?? false;
  renderSettings.m_ShowHiddenFields = aOptions.includeHiddenFields ?? false;

  const symbolToPlot = aSymbol.IsDerived() ? aSymbol.GetRootSymbol() : aSymbol;
  const flattened = aSymbol.Flatten();
  const plotOpts = new SCH_PLOT_OPTS();
  const files: ExportedFile[] = [];

  for (let unit = 1; unit < aSymbol.GetUnitCount() + 1; unit++) {
    for (let bodyStyle = 1; bodyStyle <= aSymbol.GetBodyStyleCount(); bodyStyle++) {
      const bb = flattened.GetUnitBoundingBox(unit, bodyStyle, !(aOptions.includeHiddenFields ?? false));

      // `PAGE_SIZE_TYPE::User`, sized to the symbol plus 20% (`:1026-1028`).
      const pageInfo = new PAGE_INFO(PAGE_SIZE_TYPE.User);
      pageInfo.SetHeightMils(schIUScale.iuToMils(bb.GetHeight() * 1.2));
      pageInfo.SetWidthMils(schIUScale.iuToMils(bb.GetWidth() * 1.2));

      const plotter = new SVG_PLOTTER();
      plotter.SetRenderSettings(renderSettings);
      plotter.SetPageSettings(pageInfo);
      plotter.SetColorMode(aOptions.color ?? true);
      plotter.SetViewport(bb.GetCenter(), schIUScale.IU_PER_MILS / 10, 1.0, false);
      plotter.SetCreator('Eeschema-SVG');
      plotter.OpenFile('');
      plotter.StartPlot('1');

      // The page centre, so the symbol sits in the middle of the fitted page.
      const offset = {
        x: pageInfo.GetWidthIU(schIUScale.IU_PER_MILS) / 2,
        y: pageInfo.GetHeightIU(schIUScale.IU_PER_MILS) / 2,
      };

      // Background, then foreground, for the draw items and the fields alike.
      symbolToPlot.Plot(plotter, true, plotOpts, unit, bodyStyle, offset, false);
      aSymbol.PlotFields(plotter, true, plotOpts, unit, bodyStyle, offset, false);
      symbolToPlot.Plot(plotter, false, plotOpts, unit, bodyStyle, offset, false);
      aSymbol.PlotFields(plotter, false, plotOpts, unit, bodyStyle, offset, false);

      plotter.EndPlot();

      files.push({ name: symbolFileName(aSymbol, unit, bodyStyle), bytes: plotter.bytes() });
    }
  }

  return files;
}
