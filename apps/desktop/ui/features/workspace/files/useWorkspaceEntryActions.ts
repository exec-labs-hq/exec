import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';

import type { FileNode } from '../../../entities/workspace/model/files.js';
import { formatHostDisplayPath, isRemoteQualifiedPath } from '../../../entities/ssh-host/public.js';
import {
  copyWorkspaceEntry,
  createWorkspaceEntry,
  renameWorkspaceEntry,
  revealWorkspaceEntry,
  trashWorkspaceEntry,
} from '../../../platform/tauri/files/entries.js';
import { errorMessage } from '../../../platform/tauri/operations.js';
import { relativePath } from './model/file-search.js';
import {
  parentWorkspaceEntryDirectory,
  type WorkspaceEntryAction,
  type WorkspaceEntryMenuTarget,
  type WorkspaceEntryTarget,
  isManagedResourceEntry,
  type WorkspaceEntryNameDialogState,
} from './model/workspace-entry-actions.js';

type WorkspaceEntryStatus = { dirtyCount: number; agentIsEditing: boolean };

interface UseWorkspaceEntryActionsOptions {
  activeThread: { id: string } | null;
  filesVersion: number;
  getWorkspaceEntryStatus?: (path: string) => WorkspaceEntryStatus;
  onOpenFile: (file: FileNode, options?: { split?: 'left' | 'right' }) => void;
  onOpenTerminal: (cwd: string) => void;
  onWorkspaceEntryRenamed?: (fromPath: string, entry: FileNode) => void;
  onWorkspaceEntryTrashed?: (path: string) => void;
  onWorkspaceFilesChanged?: () => void;
  rootPath: string | null;
}

export interface WorkspaceEntryActions {
  closeEntryNameDialog: () => void;
  closeEntryTrashDialog: () => void;
  confirmMoveToTrash: () => Promise<void>;
  entryStatus: (path: string) => WorkspaceEntryStatus;
  fileActionBusy: boolean;
  fileActionError: string | null;
  fileMenuTarget: WorkspaceEntryMenuTarget | null;
  fileMenuTriggerRef: { current: HTMLElement | null };
  nameDialog: WorkspaceEntryNameDialogState | null;
  openFileMenu: (event: MouseEvent<HTMLButtonElement>, target: WorkspaceEntryTarget) => void;
  openFileMenuFromKeyboard: (event: KeyboardEvent<HTMLButtonElement>, target: WorkspaceEntryTarget) => void;
  selectFileAction: (action: WorkspaceEntryAction, target: WorkspaceEntryMenuTarget) => void;
  submitEntryName: (name: string) => Promise<void>;
  trashTarget: FileNode | null;
  dismissFileMenu: () => void;
}

/** Owns workspace-entry menus and mutating actions while the rail owns their views. */
export function useWorkspaceEntryActions({
  activeThread,
  filesVersion,
  getWorkspaceEntryStatus,
  onOpenFile,
  onOpenTerminal,
  onWorkspaceEntryRenamed,
  onWorkspaceEntryTrashed,
  onWorkspaceFilesChanged,
  rootPath,
}: UseWorkspaceEntryActionsOptions): WorkspaceEntryActions {
  const [fileMenuTarget, setFileMenuTarget] = useState<WorkspaceEntryMenuTarget | null>(null);
  const [nameDialog, setNameDialog] = useState<WorkspaceEntryNameDialogState | null>(null);
  const [trashTarget, setTrashTarget] = useState<FileNode | null>(null);
  const [fileActionBusy, setFileActionBusy] = useState(false);
  const [fileActionError, setFileActionError] = useState<string | null>(null);
  const fileMenuTriggerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    setFileMenuTarget(null);
    setNameDialog(null);
    setTrashTarget(null);
    setFileActionError(null);
  }, [filesVersion, rootPath]);

  const showFileActionError = useCallback((error: unknown): void => {
    setFileActionError(errorMessage(error));
  }, []);
  const entryStatus = useCallback((path: string): WorkspaceEntryStatus =>
    getWorkspaceEntryStatus?.(path) ?? { dirtyCount: 0, agentIsEditing: false }, [getWorkspaceEntryStatus]);
  const copyText = useCallback((value: string): void => {
    if (!navigator.clipboard?.writeText) {
      setFileActionError('Copying is unavailable in this window.');
      return;
    }
    void navigator.clipboard.writeText(value).catch((error: unknown) => {
      setFileActionError(errorMessage(error, "Couldn't copy path to clipboard. Try again."));
    });
  }, []);

  const openFileMenu = useCallback((event: MouseEvent<HTMLButtonElement>, target: WorkspaceEntryTarget): void => {
    event.preventDefault();
    event.currentTarget.focus();
    fileMenuTriggerRef.current = event.currentTarget;
    setFileActionError(null);
    setFileMenuTarget({ ...target, x: event.clientX, y: event.clientY, managed: isManagedResourceEntry(rootPath, target.path) });
  }, [rootPath]);
  const openFileMenuFromKeyboard = useCallback((event: KeyboardEvent<HTMLButtonElement>, target: WorkspaceEntryTarget): void => {
    if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
    event.preventDefault();
    const bounds = event.currentTarget.getBoundingClientRect();
    fileMenuTriggerRef.current = event.currentTarget;
    setFileActionError(null);
    setFileMenuTarget({ ...target, x: bounds.left, y: bounds.bottom, managed: isManagedResourceEntry(rootPath, target.path) });
  }, [rootPath]);

  const selectFileAction = useCallback((action: WorkspaceEntryAction, target: WorkspaceEntryMenuTarget): void => {
    const parentPath = target.kind === 'folder' ? target.path : parentWorkspaceEntryDirectory(target.path);
    const protectAgentDocument = (): boolean => {
      if (!entryStatus(target.path).agentIsEditing) return true;
      setFileActionError('Finish the current document task before changing this item.');
      return false;
    };
    switch (action) {
      case 'open-split-right': onOpenFile(target, { split: 'right' }); return;
      case 'open-split-left': onOpenFile(target, { split: 'left' }); return;
      case 'new-file': setNameDialog({ mode: 'file', target, parentPath }); return;
      case 'new-folder': setNameDialog({ mode: 'folder', target, parentPath }); return;
      case 'copy':
        if (isRemoteQualifiedPath(target.path)) return;
        if (activeThread) {
          void copyWorkspaceEntry(activeThread.id, target.path).catch((error: unknown) => {
            setFileActionError(errorMessage(error, "Couldn't duplicate this item. Try again."));
          });
        }
        return;
      case 'copy-path': copyText(formatHostDisplayPath(target.path)); return;
      case 'copy-relative-path': if (rootPath) copyText(relativePath(rootPath, target.path)); return;
      case 'open-terminal': onOpenTerminal(parentPath); return;
      case 'reveal':
        if (isRemoteQualifiedPath(target.path)) return;
        if (activeThread) {
          void revealWorkspaceEntry(activeThread.id, target.path).catch((error: unknown) => {
            setFileActionError(errorMessage(error, "Couldn't reveal this item in Finder. Try again."));
          });
        }
        return;
      case 'rename': if (target.managed) return; if (protectAgentDocument()) setNameDialog({ mode: 'rename', target, parentPath }); return;
      case 'delete': if (target.managed) return; if (protectAgentDocument()) setTrashTarget(target); return;
    }
  }, [activeThread, copyText, entryStatus, onOpenFile, onOpenTerminal, rootPath, showFileActionError]);

  const submitEntryName = useCallback(async (name: string): Promise<void> => {
    if (!nameDialog || !activeThread || fileActionBusy) return;
    setFileActionBusy(true);
    setFileActionError(null);
    try {
      if (nameDialog.mode === 'rename') {
        if (entryStatus(nameDialog.target.path).agentIsEditing) throw new Error('Finish the current document task before changing this item.');
        const entry = await renameWorkspaceEntry(activeThread.id, nameDialog.target.path, name);
        onWorkspaceEntryRenamed?.(nameDialog.target.path, entry);
      } else {
        const entry = await createWorkspaceEntry(activeThread.id, nameDialog.parentPath, name, nameDialog.mode === 'file' ? 'file' : 'folder');
        if (entry.kind === 'file') onOpenFile(entry);
      }
      setNameDialog(null);
      onWorkspaceFilesChanged?.();
    } catch (error) {
      showFileActionError(error);
    } finally {
      setFileActionBusy(false);
    }
  }, [activeThread, entryStatus, fileActionBusy, nameDialog, onOpenFile, onWorkspaceEntryRenamed, onWorkspaceFilesChanged, showFileActionError]);

  const confirmMoveToTrash = useCallback(async (): Promise<void> => {
    if (!trashTarget || !activeThread || fileActionBusy) return;
    if (entryStatus(trashTarget.path).agentIsEditing) {
      setFileActionError('Finish the current document task before changing this item.');
      return;
    }
    setFileActionBusy(true);
    setFileActionError(null);
    try {
      await trashWorkspaceEntry(activeThread.id, trashTarget.path);
      onWorkspaceEntryTrashed?.(trashTarget.path);
      setTrashTarget(null);
      onWorkspaceFilesChanged?.();
    } catch (error) {
      showFileActionError(error);
    } finally {
      setFileActionBusy(false);
    }
  }, [activeThread, entryStatus, fileActionBusy, onWorkspaceEntryTrashed, onWorkspaceFilesChanged, showFileActionError, trashTarget]);

  const closeEntryNameDialog = useCallback((): void => {
    if (!fileActionBusy) { setNameDialog(null); setFileActionError(null); }
  }, [fileActionBusy]);
  const closeEntryTrashDialog = useCallback((): void => {
    if (!fileActionBusy) { setTrashTarget(null); setFileActionError(null); }
  }, [fileActionBusy]);
  const dismissFileMenu = useCallback((): void => { setFileMenuTarget(null); }, []);

  return {
    closeEntryNameDialog, closeEntryTrashDialog, confirmMoveToTrash, dismissFileMenu, entryStatus,
    fileActionBusy, fileActionError, fileMenuTarget, fileMenuTriggerRef, nameDialog, openFileMenu,
    openFileMenuFromKeyboard, selectFileAction, submitEntryName, trashTarget,
  };
}
