import { invokeFinite } from '../client.js';
import { isBrowserPreview } from '../runtime.js';
import type { StudioHistoryState } from './contracts.js';

/** `image`: the pasteboard holds a picture for the shared import owner. `none`: nothing usable. */
export type StudioClipboardPaste =
  | { kind: 'scene'; nodeIds: string[]; update: string; history: StudioHistoryState }
  | { kind: 'image' }
  | { kind: 'none' };

function call<T>(command: string, args: Record<string, unknown>): Promise<T> {
  return isBrowserPreview
    ? Promise.reject(new Error('Canvases are unavailable in the browser preview.'))
    : invokeFinite<T>(command, args);
}

/** Native encodes the nodes and writes the pasteboard; no HTML or bytes cross this boundary. */
export const studioClipboardCopy = (args: { project_id: string; client_id: string; node_ids: string[] }) =>
  call<Record<string, never>>('studio_clipboard_copy', args);
export const studioClipboardPaste = (args: {
  project_id: string; client_id: string; state_vector?: string; at?: { x: number; y: number };
}) => call<StudioClipboardPaste>('studio_clipboard_paste', args);
