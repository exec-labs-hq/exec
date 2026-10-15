import { invokeFinite } from '../client.js';
import { isBrowserPreview } from '../runtime.js';

export interface StudioRunSummary {
  created: number;
  updated: number;
  deleted: number;
  images: string[];
}

function call<T>(command: string, args: Record<string, unknown>): Promise<T> {
  return isBrowserPreview
    ? Promise.reject(new Error('Canvases are unavailable in the browser preview.'))
    : invokeFinite<T>(command, args);
}

export const studioRunEnd = (args: {
  project_id: string; run_id: string; outcome: 'completed' | 'failed' | 'stopped';
}) => call<{ summary: StudioRunSummary }>('studio_run_end', args);

export const studioRunUndo = (args: { project_id: string; run_id: string }) =>
  call<{ undone: number; cancelledGenerations?: number }>('studio_run_undo', args);
