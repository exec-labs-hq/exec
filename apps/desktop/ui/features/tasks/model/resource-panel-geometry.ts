/**
 * Result-panel geometry. `C` is the measured task content width in CSS px.
 * An untouched panel (width equal to PANEL_PREFERRED_WIDTH) takes the Projects canvas split: the chat keeps
 * PANEL_CHAT_RATIO of C and the viewer takes the rest. A dragged width is honoured within the bounds.
 */
export const PANEL_PREFERRED_WIDTH = 420;
export const PANEL_MIN_WIDTH = 360;
export const PANEL_MAX_WIDTH = 1600;
export const PANEL_MIN_CHAT_WIDTH = 320;
export const PANEL_CHAT_RATIO = 0.38;
export const PANEL_DIVIDER_WIDTH = 1;
export const PANEL_DOCK_THRESHOLD = 921;
/** The overview is a fixed, narrow sidebar. It docks wherever the chat keeps its floor beside it. */
export const PANEL_OVERVIEW_WIDTH = 320;
export const PANEL_OVERVIEW_DOCK_THRESHOLD = PANEL_OVERVIEW_WIDTH + PANEL_MIN_CHAT_WIDTH + PANEL_DIVIDER_WIDTH + 80;

export type PanelLayout =
  | { readonly mode: 'docked'; readonly panelWidth: number; readonly chatWidth: number }
  | { readonly mode: 'replace' };

/** Largest docked panel: the cap, and the chat floor plus divider. */
export function maxPanelWidth(contentWidth: number): number {
  return Math.min(PANEL_MAX_WIDTH, contentWidth - PANEL_MIN_CHAT_WIDTH - PANEL_DIVIDER_WIDTH);
}

export function clampPreferredWidth(width: number): number {
  if (!Number.isFinite(width)) return PANEL_PREFERRED_WIDTH;
  return Math.min(PANEL_MAX_WIDTH, Math.max(PANEL_MIN_WIDTH, Math.round(width)));
}

/**
 * An unmeasured region (null) is treated as replace so nothing is double-mounted.
 * With no resource selected the panel is the overview sidebar: fixed width, never the Projects split.
 */
export function computePanelLayout(contentWidth: number | null, preferredWidth: number, overview = false): PanelLayout {
  if (overview) {
    return contentWidth !== null && contentWidth >= PANEL_OVERVIEW_DOCK_THRESHOLD
      ? { mode: 'docked', panelWidth: PANEL_OVERVIEW_WIDTH, chatWidth: contentWidth - PANEL_OVERVIEW_WIDTH - PANEL_DIVIDER_WIDTH }
      : { mode: 'replace' };
  }
  if (contentWidth === null || !(contentWidth >= PANEL_DOCK_THRESHOLD)) return { mode: 'replace' };
  const max = maxPanelWidth(contentWidth);
  const wanted = preferredWidth === PANEL_PREFERRED_WIDTH
    ? contentWidth - PANEL_DIVIDER_WIDTH - Math.round(contentWidth * PANEL_CHAT_RATIO) : preferredWidth;
  const panelWidth = Math.max(PANEL_MIN_WIDTH, Math.min(wanted, max));
  return { mode: 'docked', panelWidth, chatWidth: contentWidth - panelWidth - PANEL_DIVIDER_WIDTH };
}
