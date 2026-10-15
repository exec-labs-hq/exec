import { invokeFinite } from '../client.js';
import { isBrowserPreview } from '../runtime.js';
import type { StudioHistoryState } from './contracts.js';

function call<T>(command: string, args: Record<string, unknown>): Promise<T> {
  return isBrowserPreview
    ? Promise.reject(new Error('Canvases are unavailable in the browser preview.'))
    : invokeFinite<T>(command, args);
}
export const studioSyncPush = (args: {
  project_id: string; client_id: string; update: string;
  origin: { actor: string; clientId?: string; label: string };
}) => call<{ history: StudioHistoryState }>('studio_sync_push', args);
export const studioUndo = (args: { project_id: string; client_id: string; state_vector?: string }) =>
  call<{ history: StudioHistoryState; label?: string; update: string }>('studio_undo', args);
export const studioRedo = (args: { project_id: string; client_id: string; state_vector?: string }) =>
  call<{ history: StudioHistoryState; label?: string; update: string }>('studio_redo', args);
export const studioViewportReport = (args: {
  project_id: string; client_id: string; page_id: string;
  rect: { x: number; y: number; width: number; height: number };
  obstacles?: readonly { x: number; y: number; width: number; height: number }[];
}) => call<Record<string, never>>('studio_viewport_report', args);
export const studioSelectionReport = (args: {
  project_id: string; client_id: string; node_ids: string[];
}) => call<Record<string, never>>('studio_selection_report', args);
