import type { CanvasWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';

/** Which canvases the picker lists: the repository's unsaved drafts or the worktree's saved ones. */
export type CanvasPickerScope = 'drafts' | 'saved';

export type OpenStudioProject = (
  slug: string,
  expectedProjectId?: string,
  isCurrent?: () => boolean,
  draft?: boolean,
  surface?: 'editor',
  targetThreadId?: string,
) => Promise<string | null>;
/** Transient project discovery, owned by the exact surface that opened it. */
export interface CanvasOpenPickerProps {
  tab: CanvasWorkspaceTab;
  openCanvas: OpenStudioProject;
  isCurrent: () => boolean;
  onDismiss: () => void;
  initialScope?: CanvasPickerScope;
  title?: string;
}
