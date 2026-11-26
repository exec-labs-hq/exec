export interface StudioHistoryState {
  revision: number;
  canUndo: boolean;
  canRedo: boolean;
  undoLabel: string | null;
  redoLabel: string | null;
}
export interface StudioConflictState {
  externalChangedFiles: readonly string[];
  mergeConflicts: readonly { pageId: string; file: string }[];
}
export type StudioProjectListEntry = {
  slug: string; title: string;
  pages: readonly { id: string; name: string; file: string }[];
  updatedAt: string | null;
  /** `editor` when the project holds a video timeline, so it reopens in the video editor. */
  surface?: 'editor';
} & ({ missing: false; projectId: string } | { missing: true; projectId?: string });
export interface StudioProjectOpenResult {
  projectId: string;
  title: string;
  update: string;
  history: StudioHistoryState;
  conflict: StudioConflictState;
}
export type StudioProjectEdit =
  | { kind: 'title'; title: string }
  | { kind: 'page_create'; name: string }
  | { kind: 'page_rename'; id: string; name: string }
  | { kind: 'page_delete'; id: string }
  | { kind: 'page_order'; ids: string[] }
  | { kind: 'image_settings'; model: string; params: Record<string, unknown> }
  | {
      kind: 'media_settings';
      mediaKind: 'image' | 'music' | 'voice' | 'sfx' | 'transcribe';
      model: string;
      params: Record<string, unknown>;
    };

export interface StudioFontFace {
  name: string;
  fontId: string;
  faceIndex: number;
}
export interface StudioFontFamily {
  family: string;
  fontId: string;
  styles: readonly StudioFontFace[];
}
