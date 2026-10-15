import type { CanvasPanel, CanvasPanelsState } from "../model/chrome.js";

/** Contracts 11.7 "Panel visibility": a window-wide user preference, never document data. */
export const PANELS_KEY = "exec.studio.panels.v1";
const MAX_STORED_BYTES = 256;
/** A fresh window opens with Layers showing and the inspector tucked away. */
const DEFAULT: CanvasPanelsState = { left: true, inspector: false, focus: "left" };
/** Below this pane width only the most recently opened panel is shown. */
export const NARROW_PANE = 720;
/** Below this pane width no panel is shown. */
export const MIN_PANEL_PANE = 480;

function read(storage: Storage | undefined): CanvasPanelsState {
  try {
    const raw = storage?.getItem(PANELS_KEY);
    if (!raw || raw.length > MAX_STORED_BYTES) return DEFAULT;
    const value: unknown = JSON.parse(raw);
    if (typeof value !== "object" || value === null) return DEFAULT;
    const { left, inspector, focus } = value as Record<string, unknown>;
    if (typeof left !== "boolean" || typeof inspector !== "boolean" || (focus !== "left" && focus !== "inspector")) return DEFAULT;
    return { left, inspector, focus };
  } catch {
    return DEFAULT;
  }
}

export interface PanelsStore {
  get(): CanvasPanelsState;
  toggle(panel: CanvasPanel): void;
  subscribe(listener: () => void): () => void;
}

/** A failing storage never throws: the in-memory value stays authoritative for this window. */
export function createPanelsStore(storage: Storage | undefined): PanelsStore {
  let state = read(storage);
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    toggle(panel) {
      const open = !state[panel];
      state = { ...state, [panel]: open, focus: open ? panel : state.focus };
      try {
        storage?.setItem(PANELS_KEY, JSON.stringify(state));
      } catch {
        // Storage is a convenience; the preference still holds for this session.
      }
      for (const listener of [...listeners]) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

/** Which panels actually render at this pane width (the preference itself is never rewritten). */
export function visiblePanels(state: CanvasPanelsState, width: number): { left: boolean; inspector: boolean } {
  if (width < MIN_PANEL_PANE) return { left: false, inspector: false };
  if (width >= NARROW_PANE || !(state.left && state.inspector)) return { left: state.left, inspector: state.inspector };
  return { left: state.focus === "left", inspector: state.focus === "inspector" };
}
