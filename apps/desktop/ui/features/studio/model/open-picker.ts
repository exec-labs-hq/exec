import type { CanvasWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';

/** Which canvases the picker lists: the repository's unsaved drafts or the worktree's saved ones. */
export type CanvasPickerScope = 'drafts' | 'saved';

/** Transient canvas discovery, owned by the exact surface that opened it. */
export interface CanvasOpenPickerProps {
  tab: CanvasWorkspaceTab;
  openCanvas: (slug: string, expectedProjectId?: string, isCurrent?: () => boolean, draft?: boolean) => Promise<string | null>;
  isCurrent: () => boolean;
  onDismiss: () => void;
}
