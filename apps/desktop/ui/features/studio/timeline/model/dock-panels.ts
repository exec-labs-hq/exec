export type DockPanel = 'assets' | 'motion' | 'storyboard' | 'inspector';
export type DockPanelState = Readonly<Record<DockPanel, boolean>>;

export const CLOSED_PANELS: DockPanelState = { assets: false, motion: false, storyboard: false, inspector: false };

/** When one panel must win, the inspector outranks the others because it follows the person's selection. */
const PRIORITY: readonly DockPanel[] = ['inspector', 'storyboard', 'motion', 'assets'];

/**
 * What is actually showing. A wide dock shows every open panel side by side. A compact dock has room
 * for one overlay, so it shows only the highest-priority open panel.
 */
export function visiblePanels(state: DockPanelState, compact: boolean): DockPanelState {
  if (!compact) return state;
  const winner = PRIORITY.find((panel) => state[panel]);
  return winner ? { ...CLOSED_PANELS, [winner]: true } : state;
}

/** Sets one panel on or off against what is visible now; opening in a compact dock closes the others. */
export function withPanel(state: DockPanelState, panel: DockPanel, open: boolean, compact: boolean): DockPanelState {
  const visible = visiblePanels(state, compact);
  if (visible[panel] === open) return state;
  return compact && open ? { ...CLOSED_PANELS, [panel]: true } : { ...visible, [panel]: open };
}
