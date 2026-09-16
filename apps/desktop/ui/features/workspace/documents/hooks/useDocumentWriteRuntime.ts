import { useCallback, useEffect, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';

import {
  reconcileRenamedWorkspacePath,
} from '../../../../entities/workspace-tab/model/file-reconciliation.js';
import {
  isSavedMarkdownTab,
  updateMarkdownTab,
} from '../../../../entities/workspace-tab/model/markdown-tabs.js';
import { activateTab, type WorkspaceTabsState } from '../../../../entities/workspace-tab/model/state.js';
import type { MarkdownWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';
import {
  createMarkdownWorkspaceFile,
  renameMarkdownWorkspaceFile,
  writeWorkspaceFile,
} from '../../../../platform/tauri/files/content.js';
import { useDocumentAgent } from '../agent/hooks/useDocumentAgent.js';
import type { DocumentAgent } from '../agent/model/contracts.js';

export interface DocumentWriteRuntimeTabsPort {
  current: MutableRefObject<WorkspaceTabsState>;
  setCurrent: Dispatch<SetStateAction<WorkspaceTabsState>>;
}

export interface DocumentWriteRuntimeActionsPort {
  activeThreadId: string | null;
  activeThreadIdRef: MutableRefObject<string | null>;
  openThreadWorkspace: (threadId: string) => void;
  setChangesVersion: Dispatch<SetStateAction<number>>;
  setFilesVersion: Dispatch<SetStateAction<number>>;
}

interface UseDocumentWriteRuntimeOptions {
  actions: DocumentWriteRuntimeActionsPort;
  tabs: DocumentWriteRuntimeTabsPort;
}

export interface DocumentWriteRuntime {
  documentAgent: DocumentAgent;
  documentAgentRef: MutableRefObject<DocumentAgent>;
  openDocumentAgentRun: () => void;
  saveMarkdownDocument: (tabId: string, title: string) => Promise<void>;
}

/** Coordinates every durable Markdown write with its document-agent lifecycle. */
export function useDocumentWriteRuntime({ actions, tabs }: UseDocumentWriteRuntimeOptions): DocumentWriteRuntime {
  const {
    activeThreadId,
    activeThreadIdRef,
    openThreadWorkspace,
    setChangesVersion,
    setFilesVersion,
  } = actions;
  const { current: workspaceTabsRef, setCurrent: setWorkspaceTabs } = tabs;
  const markdownWriteQueues = useRef(new Map<string, Promise<unknown>>());

  const queueMarkdownWrite = useCallback(<T,>(tabId: string, write: () => Promise<T>): Promise<T> => {
    const queue = markdownWriteQueues.current;
    const previous = queue.get(tabId) ?? Promise.resolve();
    const admitted = previous.catch(() => undefined).then(write);
    // Keep a settled promise in the queue so one failed write cannot starve a
    // later save, flush, restore, or revert for this one document.
    const tail = admitted.catch(() => undefined).then(() => {
      if (queue.get(tabId) === tail) queue.delete(tabId);
    });
    queue.set(tabId, tail);
    return admitted;
  }, []);

  const writeMarkdownDocument = useCallback(async (tabId: string, title: string): Promise<void> => {
    const tab = workspaceTabsRef.current.tabs.find((item) => item.id === tabId);
    if (!tab || tab.kind !== 'markdown') return;

    if (!isSavedMarkdownTab(tab)) {
      const created = await createMarkdownWorkspaceFile(tab.threadId, title, tab.content);
      setWorkspaceTabs((current) => updateMarkdownTab(current, tabId, {
        title: created.name,
        path: created.path,
        metadata: created,
        savedContent: tab.content,
      }));
      setFilesVersion((version) => version + 1);
      setChangesVersion((version) => version + 1);
      return;
    }

    // Capture the requested content once. A later keystroke remains dirty
    // because this patch changes savedContent but never replaces content.
    const content = tab.content;
    const sourcePath = tab.path;
    let metadata = tab.metadata;
    if (tab.content !== tab.savedContent) {
      metadata = await writeWorkspaceFile(sourcePath, content, metadata.modifiedAt);
      setWorkspaceTabs((current) => updateMarkdownTab(current, tabId, {
        metadata,
        savedContent: content,
      }));
      setChangesVersion((version) => version + 1);
    }

    // Save completes before a rename so a failed rename leaves the original
    // path containing the exact content the person asked to persist.
    if (title === tab.title) return;
    const renamed = await renameMarkdownWorkspaceFile(tab.threadId, sourcePath, title);
    setWorkspaceTabs((current) => reconcileRenamedWorkspacePath(current, sourcePath, renamed));
    setFilesVersion((version) => version + 1);
    setChangesVersion((version) => version + 1);
  }, [setChangesVersion, setFilesVersion, setWorkspaceTabs, workspaceTabsRef]);

  const saveMarkdownDocument = useCallback((tabId: string, title: string): Promise<void> => (
    queueMarkdownWrite(tabId, () => writeMarkdownDocument(tabId, title))
  ), [queueMarkdownWrite, writeMarkdownDocument]);

  const readMarkdownDocument = useCallback((tabId: string): MarkdownWorkspaceTab | null => {
    const tab = workspaceTabsRef.current.tabs.find((item) => item.id === tabId);
    return tab?.kind === 'markdown' ? tab : null;
  }, [workspaceTabsRef]);

  const documentAgent = useDocumentAgent({
    read: readMarkdownDocument,
    flush: (tabId) => {
      const tab = readMarkdownDocument(tabId);
      return tab
        ? saveMarkdownDocument(tabId, tab.title)
        : Promise.reject(new Error('This document is no longer open.'));
    },
    adopt: (tabId, content, metadata) => {
      setWorkspaceTabs((current) => updateMarkdownTab(current, tabId, {
        content,
        savedContent: content,
        metadata,
      }));
      setChangesVersion((version) => version + 1);
    },
    queueWrite: queueMarkdownWrite,
  });
  const documentAgentRef = useRef(documentAgent);
  documentAgentRef.current = documentAgent;

  const openDocumentAgentRun = useCallback((): void => {
    const run = documentAgentRef.current.state.run;
    if (!run) return;
    if (activeThreadIdRef.current !== run.threadId) openThreadWorkspace(run.threadId);
    setWorkspaceTabs((current) => activateTab(current, run.tabId));
  }, [activeThreadIdRef, openThreadWorkspace, setWorkspaceTabs]);

  // A document turn belongs to its worktree. Changing worktrees stops it so
  // the agent cannot write behind a different workspace surface.
  useEffect(() => {
    documentAgentRef.current.stop();
  }, [activeThreadId]);

  return { documentAgent, documentAgentRef, openDocumentAgentRun, saveMarkdownDocument };
}
