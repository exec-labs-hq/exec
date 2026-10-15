import type { Editor } from '@exec-studio/core/editor';
import type { ProjectDoc } from '@exec-studio/sync';
import type { StudioHistoryState } from '../../../platform/tauri/studio/contracts.js';
export type { StudioConflictState, StudioHistoryState } from '../../../platform/tauri/studio/contracts.js';

export type CanvasPaneState = 'loading' | 'ready' | 'reconnecting' | 'failed' | 'missing';
export interface CanvasDiskConflict {
  files: readonly string[];
  readOnlyPageIds: readonly string[];
}
export interface StudioProjectView {
  state: CanvasPaneState;
  project: ProjectDoc | null;
  editor: Editor | null;
  clientId: string;
  canEdit: boolean;
  saveError: string | null;
  diskConflict: CanvasDiskConflict | null;
  history: StudioHistoryState;
  retry: () => Promise<void>;
  resolveConflict: (choice: 'keep_mine' | 'load_disk') => Promise<void>;
}
