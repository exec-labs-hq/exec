import { useSyncExternalStore } from "react";
import { createPanelsStore, type PanelsStore } from "./canvas-panels.js";

const windowStore = createPanelsStore(typeof window === "undefined" ? undefined : safeStorage());

function safeStorage(): Storage | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

/** Every canvas tab in the window reads the same preference. A store is injectable for tests. */
export function useCanvasPanels(store: PanelsStore = windowStore) {
  const panels = useSyncExternalStore(store.subscribe, store.get, store.get);
  return { panels, toggle: store.toggle };
}
