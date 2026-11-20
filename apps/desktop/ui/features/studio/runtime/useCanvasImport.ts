import { useRef, useState } from 'react';
import { studioMediaImport } from '../../../platform/tauri/studio/media.js';
import type { CanvasWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';
import type { StudioFileOperationResult } from '../model/file-operation.js';
import { formatImportToast, IMPORT_FAILED } from '../model/import-notice.js';
import type { StudioProjectView } from '../model/project-view.js';
import { useCanvasFileOperation } from './useCanvasFileOperation.js';
import { useDerivedMediaFills } from './useDerivedMediaFills.js';

export { IMPORT_FAILED };

export type ImportRequest =
  | { source: 'dialog'; at?: { x: number; y: number }; fillNodeId?: string }
  | { source: 'clipboard'; at: { x: number; y: number } }
  | { source: 'drop'; dropToken: string; at: { x: number; y: number } };

export type ImportedMediaBatch = Extract<StudioFileOperationResult, { kind: 'import' }>;

interface ImportSession {
  settle: () => Promise<void>;
  getCanEdit: () => boolean;
  isCurrent: () => boolean;
}

interface LocalImportNotice {
  projectId: string;
  refusedId: number | null;
  dismissedId: unknown;
}

export interface CanvasImportCallbacks {
  readonly onImported?: (batch: ImportedMediaBatch) => void;
  readonly onImportFailed?: () => void;
}

/**
 * Native media import for one canvas (images, video, audio). File reads stay native;
 * settles completed edits first, then runs the finite file operation and formats structured toast copy.
 */
export function useCanvasImport(
  tab: CanvasWorkspaceTab,
  view: StudioProjectView,
  getSession: () => ImportSession | null,
  callbacks?: CanvasImportCallbacks,
) {
  const cbRef = useRef(callbacks);
  cbRef.current = callbacks;
  const files = useCanvasFileOperation(tab.projectId, {
    onCompleted: (res) => {
      if (res.kind === 'import') cbRef.current?.onImported?.(res);
    },
    onTerminalError: () => cbRef.current?.onImportFailed?.(),
  });
  useDerivedMediaFills(tab.projectId, view.project ?? null, view.editor ?? null);
  const inFlightRef = useRef(false);
  const [notice, setNotice] = useState<LocalImportNotice>({
    projectId: tab.projectId,
    refusedId: null,
    dismissedId: null,
  });

  const currentNotice =
    notice.projectId === tab.projectId
      ? notice
      : { projectId: tab.projectId, refusedId: null, dismissedId: null };

  const importMedia = async (request: ImportRequest = { source: 'dialog' }): Promise<void> => {
    if (request.source === 'clipboard' && (inFlightRef.current || files.status?.state === 'pending')) {
      return;
    }
    inFlightRef.current = true;
    setNotice({ projectId: tab.projectId, refusedId: null, dismissedId: null });
    try {
      const session = getSession();
      if (!session || !session.getCanEdit()) throw new Error('This canvas cannot be edited right now.');
      await session.settle();
      if (!session.isCurrent() || !session.getCanEdit()) throw new Error('This canvas changed. Try again.');
      await files.start(() =>
        studioMediaImport({
          project_id: tab.projectId,
          client_id: view.clientId,
          source: request.source,
          ...(request.at !== undefined ? { at: request.at } : {}),
          ...(request.source === 'dialog' && request.fillNodeId !== undefined
            ? { fill_node_id: request.fillNodeId }
            : {}),
          ...(request.source === 'drop' ? { drop_token: request.dropToken } : {}),
        }),
      );
    } catch (error) {
      setNotice((prev) => ({
        projectId: tab.projectId,
        refusedId: ((prev.projectId === tab.projectId ? prev.refusedId : null) ?? 0) + 1,
        dismissedId: null,
      }));
      cbRef.current?.onImportFailed?.();
      throw error;
    } finally {
      inFlightRef.current = false;
    }
  };

  const refusedToken =
    files.status && files.status.state !== 'pending' ? null : currentNotice.refusedId;
  const rawToast = formatImportToast(files.status, refusedToken);
  const importToast = rawToast && rawToast.id !== currentNotice.dismissedId ? rawToast : null;
  const failed = files.status?.state === 'failed';
  return {
    importMedia,
    importError: failed || refusedToken !== null ? (rawToast?.description ?? IMPORT_FAILED) : null,
    importToast,
    dismissImportToast: () => {
      if (rawToast) {
        setNotice((prev) => ({
          projectId: tab.projectId,
          refusedId: prev.projectId === tab.projectId ? prev.refusedId : null,
          dismissedId: rawToast.id,
        }));
      }
    },
  };
}
