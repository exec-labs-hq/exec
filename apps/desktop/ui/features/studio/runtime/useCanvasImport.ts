import { useState } from 'react';
import { studioMediaImport } from '../../../platform/tauri/studio/media.js';
import type { StudioProjectView } from '../model/project-view.js';
import type { CanvasWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';
import { useCanvasFileOperation } from './useCanvasFileOperation.js';

export const IMPORT_FAILED = "This image can't be added. Use PNG, JPG, WEBP, or GIF under 50 MB.";

export type ImportRequest =
  | { source: 'dialog' }
  | { source: 'clipboard'; at: { x: number; y: number } }
  | { source: 'drop'; dropToken: string; at: { x: number; y: number } };

/** The retained session the import settles against; read at call time, never captured. */
interface ImportSession {
  settle: () => Promise<void>;
  getCanEdit: () => boolean;
  isCurrent: () => boolean;
}

/**
 * Native image import for one canvas. The dialog, clipboard and file reads are native;
 * this owner settles completed edits first, then starts the finite file operation and
 * reports a terminal failure as fixed copy.
 */
export function useCanvasImport(
  tab: CanvasWorkspaceTab,
  view: StudioProjectView,
  getSession: () => ImportSession | null,
) {
  const files = useCanvasFileOperation(tab.projectId);
  const [refused, setRefused] = useState(false);
  const importMedia = async (request: ImportRequest = { source: 'dialog' }) => {
    setRefused(false);
    try {
      const session = getSession();
      if (!session || !session.getCanEdit()) throw new Error('This canvas cannot be edited right now.');
      await session.settle();
      if (!session.isCurrent() || !session.getCanEdit()) throw new Error('This canvas changed. Try again.');
      await files.start(() => studioMediaImport({
        project_id: tab.projectId,
        client_id: view.clientId,
        source: request.source,
        ...('at' in request ? { at: request.at } : {}),
        ...(request.source === 'drop' ? { drop_token: request.dropToken } : {}),
      }));
    } catch (error) {
      setRefused(true);
      throw error;
    }
  };
  const failed = files.status?.state === 'failed';
  return { importMedia, importError: failed || refused ? IMPORT_FAILED : null };
}
