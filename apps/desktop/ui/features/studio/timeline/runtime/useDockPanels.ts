import { useCallback, useState } from 'react';
import { CLOSED_PANELS, visiblePanels, withPanel, type DockPanel, type DockPanelState } from '../model/dock-panels.js';

export interface DockPanels extends DockPanelState {
  readonly set: (panel: DockPanel, open: boolean) => void;
  readonly toggle: (panel: DockPanel) => void;
}

/** Side-panel visibility for the timeline dock; `compact` makes the panels share one overlay slot. */
export function useDockPanels(compact: boolean, initialMediaOpen = false): DockPanels {
  const [state, setState] = useState<DockPanelState>(() => initialMediaOpen ? { ...CLOSED_PANELS, assets: true } : CLOSED_PANELS);
  const set = useCallback((panel: DockPanel, open: boolean) => setState((prev) => withPanel(prev, panel, open, compact)), [compact]);
  const toggle = useCallback(
    (panel: DockPanel) => setState((prev) => withPanel(prev, panel, !visiblePanels(prev, compact)[panel], compact)),
    [compact],
  );
  return { ...visiblePanels(state, compact), set, toggle };
}
