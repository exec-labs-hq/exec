/** Existing Canvas and Artifact lifecycle, bound to panel-owned tabs. Never project placement commands. */
export interface PanelArtifactLifecycle {
  rename: (tabId: string, title: string) => Promise<void>;
  saveDraft: (tabId: string, title?: string) => Promise<'saved' | 'needs-name'>;
  duplicate: (tabId: string) => Promise<void>;
  selectVersion: (tabId: string, versionId: string | null) => void;
  restoreVersion: (tabId: string, versionId: string) => Promise<void>;
}

export interface PanelCanvasLifecycle {
  /** Selects the canvas inside this panel. It never retargets the composer. */
  activate: (tabId: string) => void;
  close: (tabId: string) => void;
  isFocused: (tabId: string) => boolean;
  /** Moves this canvas into its own window: one writable claim, the panel keeps a Return placeholder. */
  popOut: (tabId: string) => void;
  /** Asks the canvas window to settle and return the canvas to this panel. */
  returnHere: (tabId: string) => void;
}

export interface PanelDetachLifecycle {
  /** Moves this resource into its own window; the panel keeps a Return placeholder. */
  start: (tabId: string) => void;
  /** Asks the resource's window to settle and come back (or close, for a close request). */
  returnTab: (key: string) => void;
}

export interface PanelLifecycle {
  detach: PanelDetachLifecycle;
  artifact: PanelArtifactLifecycle;
  canvas: PanelCanvasLifecycle;
}
