import { invokeFinite } from '../client.js';
import { isBrowserPreview } from '../runtime.js';
import type { StudioConflictState, StudioHistoryState, StudioProjectEdit, StudioProjectListEntry, StudioProjectOpenResult } from './contracts.js';

function call<T>(command: string, args: Record<string, unknown>): Promise<T> {
  return isBrowserPreview
    ? Promise.reject(new Error('Canvases are unavailable in the browser preview.'))
    : invokeFinite<T>(command, args);
}
export const studioProjectCreate = (args: { thread_id: string; title: string; draft?: boolean; editor?: boolean }) =>
  call<{ projectId: string; slug: string; dirLabel: string; draft: boolean }>('studio_project_create', args);
/** Saved canvases of the worktree, or with `draft` the worktree's unsaved ones (contracts 11.11). */
export const studioProjectList = (args: { thread_id: string; draft?: boolean; allow_read_only?: boolean }) =>
  call<{ projects: StudioProjectListEntry[] }>('studio_project_list', args);
export const studioProjectOpen = (args: { thread_id: string; slug: string; client_id: string; state_vector?: string; draft?: boolean; editor_project_id?: string }) =>
  call<StudioProjectOpenResult>('studio_project_open', args);
/** Moves a closed draft into its surface’s saved folder; the result is its saved folder name (contracts 11.11). */
export const studioProjectPublishDraft = (args: { thread_id: string; project_id: string; slug: string }) =>
  call<{ slug: string; dirLabel: string }>('studio_project_publish_draft', args);
/** Removes a closed draft the person chose not to save. */
export const studioProjectDiscardDraft = (args: { thread_id: string; project_id: string; slug: string; only_if_empty?: boolean }) =>
  call<Record<string, never>>('studio_project_discard_draft', args);
export const studioProjectClose = (args: { project_id: string; client_id: string }) =>
  call<Record<string, never>>('studio_project_close', args);
export const studioProjectEdit = (args: { project_id: string; client_id: string; edit: StudioProjectEdit; state_vector?: string }) =>
  call<{ id?: string; update: string; history: StudioHistoryState }>('studio_project_edit', args);
export const studioProjectResolveConflict = (args: { project_id: string; choice: 'keep_mine' | 'load_disk' }) =>
  call<{ conflict: StudioConflictState }>('studio_project_resolve_conflict', args);
