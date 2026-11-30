// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * The characteristic impedance of one track, from the board's own stackup.
 *
 * The calculators are `common/transline_calculations` — the same objects the
 * Calculator Tools and the tuning-profile panel drive — and the stackup-to-
 * parameters mapping is the panel's own (`panel_setup_tuning_profile_info.ts`,
 * `getMicrostripBoardParameters` / `getStriplineBoardParameters`, the port of
 * `panel_setup_tuning_profile_info.cpp:1344-1430`). This file adds only what a
 * headless caller needs on top: which two copper layers a track on `aLayer`
 * references, and the Z0 the analysis computes.
 *
 * The reference-layer rule is the stripline's own: the nearest copper above and
 * the nearest copper below, which is what `getStriplineBoardParameters` asserts
 * (`IsCopperLayerLowerThan( signalLayer, topReference )` and
 * `IsCopperLayerLowerThan( bottomReference, signalLayer )`).
 */
import type { PCB_LAYER_ID } from '@vyzorix/common/layer_id.js';
import { IsCopperLayerLowerThan } from '@vyzorix/common/layer_id.js';
import { LSET } from '@vyzorix/common/lset.js';
import type { BOARD } from '../board.js';
import {
  analyseMicrostripZ0,
  analyseStriplineZ0,
} from '../dialogs/panel_setup_tuning_profile_info.js';

/** The copper layers a track on `aLayer` references: nearest above, nearest below. */
export function referenceLayersFor(
  aBoard: BOARD,
  aLayer: PCB_LAYER_ID,
): { top: PCB_LAYER_ID | undefined; bottom: PCB_LAYER_ID | undefined } {
  const copper = LSET.AllCuMask(aBoard.GetCopperLayerCount()).CuStack();

  let top: PCB_LAYER_ID | undefined;
  let bottom: PCB_LAYER_ID | undefined;

  for (const layer of copper) {
    if (layer === aLayer) continue;

    if (IsCopperLayerLowerThan(layer, aLayer)) {
      if (top === undefined || IsCopperLayerLowerThan(top, layer)) top = layer;
    } else if (bottom === undefined || IsCopperLayerLowerThan(layer, bottom)) {
      bottom = layer;
    }
  }

  return { top, bottom };
}

/** Whether `aLayer` is an outer copper layer, which is what a microstrip needs. */
function isOuterCopper(aBoard: BOARD, aLayer: PCB_LAYER_ID): boolean {
  const copper = LSET.AllCuMask(aBoard.GetCopperLayerCount()).CuStack();

  return aLayer === copper[0] || aLayer === copper[copper.length - 1];
}

/**
 * The impedance of a track `aWidth` IU wide on `aLayer`, in ohms, or null when
 * the stackup cannot answer (no dielectric between the track and a reference,
 * a layer that is not copper, a zero width).
 *
 * A track on an outer layer is a microstrip; on an inner layer, a stripline
 * between its two neighbouring planes. Both come from the ported calculators,
 * so the number here and the number the tuning-profile calculator shows for the
 * same width and layer are the same function.
 */
export function trackImpedance(
  aBoard: BOARD,
  aLayer: PCB_LAYER_ID,
  aWidth: number,
): number | null {
  if (!(aWidth > 0)) return null;

  const stackup = aBoard.GetStackupOrDefault();
  const { top, bottom } = referenceLayersFor(aBoard, aLayer);

  if (isOuterCopper(aBoard, aLayer)) {
    return analyseMicrostripZ0(stackup, {
      signalLayer: aLayer,
      topReference: top,
      bottomReference: bottom,
      width: aWidth,
      gap: undefined,
    });
  }

  return analyseStriplineZ0(stackup, {
    signalLayer: aLayer,
    topReference: top,
    bottomReference: bottom,
    width: aWidth,
    gap: undefined,
  });
}
