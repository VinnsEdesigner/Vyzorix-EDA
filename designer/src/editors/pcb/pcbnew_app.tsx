// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Vyzorix EDA and contributors.
// Portions derived from KiCad, copyright The KiCad Developers. See NOTICE.md.
/**
 * `PCBNEW_APP` (`@vyzorix/pcbnew/browser/pcbnew_app.ts`): what the program gives
 * `PcbEditor.tsx`, the way `cvpcb/cvpcb_mainframe_ui.tsx`'s `CVPCB_APP` and
 * `pagelayout_editor/pl_editor_frame_ui.tsx`'s `PL_EDITOR_APP` reach theirs.
 * `pcbnew` never imports `designer`; this is the one file that wires its
 * interface back to what designer actually has.
 */
import { registerAiBridge } from '@vyzorix/ai';
import { pcbBridge } from '@vyzorix/ai/pcb_bridge.js';
import type { PcbScriptApi } from '@vyzorix/pcbnew/browser/pcb_script_api.js';
import { type ComponentProps, useCallback, useEffect, useMemo } from 'react';
import type { PCBNEW_APP } from '@vyzorix/pcbnew/browser/pcbnew_app.js';
import { PcbEditor } from '@vyzorix/pcbnew/pcb_edit_frame_ui.js';
import { Wayfinding } from '../shared/Wayfinding.js';
import { installServerDrc } from '../shared/serverDrc.js';
import {
  closeRegionSource,
  currentRegionSession,
  installRegionSource,
} from '../shared/serverRegionSource.js';
import { applyServerRatsnest } from '../shared/serverRatsnest.js';
import { PreferencesDialog } from '../../dialogs/PreferencesDialog.js';
import { HomeLink } from '../../ui/HomeLink.js';
import { SaveAsDialog } from '../../fs/SaveAsDialog.js';
import { FootprintChooserFrame } from './dialogs/footprint_chooser_frame.js';
import { Viewer3DFrame, type Viewer3DFrameProps } from './Viewer3DFrame.js';
import { FootprintModelPreview3D } from './widgets/footprint_model_preview_3d.js';
import { commonSettingsOf, storeCommonDoNotShowAgain, windowSettingsOf } from '../../pgm_app.js';
import { useToolbarEntries } from '../../ui/useToolbarEntries.js';
import { EMPTY_PCB } from '../../home/new_project.js';
import { settings } from '../../prefs/settings.js';
import {
  useCommonSettings,
  usePcbnewSettings,
  useUserColors,
  useUserThemes,
} from '../../prefs/useSettings.js';
import {
  footprintChooserIndex,
  loadLibraryFootprint,
  setProjectFootprintLibraries,
} from './footprint_lib_adapter_app.js';
import { preloadBoardLibraries } from './preload.js';
import { formatSchematicNetlist } from '@vyzorix/eeschema/cross-probing.js';
import { setHeadlessNetlistProvider } from '@vyzorix/pcbnew/browser/headless_netlist.js';

// PCB_EDIT_FRAME::FetchNetlistFromSchematic's headless answer, what an off-screen SCH_EDIT_FRAME
// would send back: pcbnew may not import eeschema, so the app wires it in. Here, with the board
// editor it serves, rather than at startup - it carries SCH_EDIT_FRAME and its tools.
setHeadlessNetlistProvider(formatSchematicNetlist);
import { cleanup3dCache } from './model_cache.js';
import { installPgm, reloadUserColorSettings } from './pcb_canvas.js';
import { addNetclassAssignment } from '@vyzorix/eeschema/tools/assign_netclass.js';

/**
 * Builds the `PCBNEW_APP` `PcbEditor` is handed. One object per mount, like
 * `DrawingSheetEditor.tsx`'s `PL_EDITOR_APP` and `cvpcb_app.tsx`'s
 * `useCvpcbApp()` — everything on it is stable across renders except the
 * settings snapshots React itself must track.
 */
export function usePcbnewApp(): PCBNEW_APP {
  const pcbCfg = usePcbnewSettings();
  const commonCfg = useCommonSettings();
  const userColors = useUserColors();
  const userThemes = useUserThemes();

  return useMemo<PCBNEW_APP>(
    () => ({
      PreferencesDialog: (props) => <PreferencesDialog {...props} />,
      HomeLink: (props) => <HomeLink {...props} />,
      SaveAsDialog: (props) => <SaveAsDialog {...props} />,
      FootprintChooserFrame: (props) => <FootprintChooserFrame {...props} />,
      ModelPreview3D: (props) => <FootprintModelPreview3D {...props} />,
      // `PCBNEW_APP.Viewer3DFrame` takes an untyped prop bag (pcbnew/ does
      // not import 3d-viewer's types), so PcbEditor.tsx's own call site is
      // what actually shapes the props; this cast just re-attaches that
      // real shape for the designer-side component.
      Viewer3DFrame: (props) => <Viewer3DFrame {...(props as unknown as Viewer3DFrameProps)} />,

      pcbnewSettings: pcbCfg,
      commonSettings: commonCfg,
      updatePcbnewSettings: (mutate) => settings.updatePcbnew(mutate),
      updateCommonSettings: (mutate) => settings.updateCommon(mutate),
      commonInputImmediateActionsLive: () => settings.common.input.immediate_actions,
      commonSettingsOf,
      storeCommonDoNotShowAgain,
      windowSettingsOf,
      installPgm: () => void installPgm(),
      reloadUserColorSettings,
      userColors,
      userThemes,

      useToolbarEntries,

      loadFootprintIndex: footprintChooserIndex,
      loadFootprint: loadLibraryFootprint,
      setProjectFootprintLibraries,
      preloadBoardLibraries,
      cleanup3dCache,

      EMPTY_PCB,
      addNetclassAssignment,
    }),
    [pcbCfg, commonCfg, userColors, userThemes],
  );
}

/**
 * The PCB editor with its `PCBNEW_APP`. The hooks `usePcbnewApp` calls only
 * run while this is mounted, as `PcbEditor`'s own settings subscriptions did
 * before the move.
 */
/** The AI pane drives the board editor while its frame exists. */
const registerAiScriptApi = (api: PcbScriptApi) => registerAiBridge(pcbBridge(api));

export function PcbEditorMount(
  props: Omit<ComponentProps<typeof PcbEditor>, 'app' | 'renderWayfinding'>,
): JSX.Element {
  const app = usePcbnewApp();

  // DRC on the engine server, when this build has one. Installed here because
  // the PCB editor is the only frame that runs DRC, and because the registry
  // lives in `pcbnew` (which cannot reach the Connect client itself).
  // `installServerDrc` is a no-op without a configured engine, so a build with
  // no server keeps DRC on this tab's worker unchanged.
  useMemo(() => installServerDrc(), []);

  // The renderer's board source. With an engine, the worker is handed the
  // board's skeleton and its items instead of 2.4 MB of text, which is the
  // difference between 241 MB of heap and something a phone survives. Without
  // one this installs nothing and the window sends the whole board as before.
  //
  // Keyed on the file name and the text: a different board, or the same one
  // reloaded, is a different session.
  useEffect(() => {
    let cancelled = false;
    void installRegionSource(props.fileName, props.text).then((ok) => {
      if (!ok && !cancelled) {
        // Not an error: no engine configured is the ordinary local-first case.
        // Said once at debug level so a surprising fallback is findable.
        console.debug('render: no engine, the painter will hold the whole board');
      }
    });
    return () => {
      cancelled = true;
      void closeRegionSource();
    };
  }, [props.fileName, props.text]);

  // The ratsnest supplier the frame hands its panel. Reads the session at call
  // time, so a board opened after this render still finds it, and returns
  // quietly when there is no engine -- the panel then draws its own graph.
  const ratsnestSupplier = useCallback(
    async (
      aBoard: Parameters<NonNullable<ComponentProps<typeof PcbEditor>['ratsnestSupplier']>>[0],
      aPanel: Parameters<NonNullable<ComponentProps<typeof PcbEditor>['ratsnestSupplier']>>[1],
    ) => {
      const session = currentRegionSession();
      if (!session) return;

      const bounds = aBoard.GetBoardEdgesBoundingBox();
      await applyServerRatsnest(session, aPanel, {
        x: bounds.GetX(),
        y: bounds.GetY(),
        w: bounds.GetWidth(),
        h: bounds.GetHeight(),
      });
    },
    [],
  );

  const renderWayfinding = useCallback(
    ({
      editor,
      runAction,
      active,
    }: {
      editor: 'pcb';
      runAction: (id: string) => boolean;
      active: boolean;
    }) => <Wayfinding editor={editor} runAction={runAction} active={active} />,
    [],
  );
  return (
    <PcbEditor
      app={app}
      registerScriptApi={registerAiScriptApi}
      renderWayfinding={renderWayfinding}
      ratsnestSupplier={ratsnestSupplier}
      {...props}
    />
  );
}
