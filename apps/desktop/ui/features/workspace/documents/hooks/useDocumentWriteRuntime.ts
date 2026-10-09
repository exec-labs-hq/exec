import { useCallback, useEffect, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';

import {
  reconcileRenamedWorkspacePath,
} from '../../../../entities/workspace-tab/model/file-reconciliation.js';
import {
  isSavedMarkdownTab,
  isUnloadedMarkdownTab,
  updateMarkdownTab,
} from '../../../../entities/workspace-tab/model/markdown-tabs.js';
import { activateTab, type WorkspaceTabsState } from '../../../../entities/workspace-tab/model/state.js';
import type { MarkdownWorkspaceTab, SavedMarkdownWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';
import {
  createMarkdownWorkspaceFile,
  getFileMetadata,
  readWorkspaceFile,
  renameMarkdownWorkspaceFile,
  writeWorkspaceFile,
} from '../../../../platform/tauri/files/content.js';
import { useDocumentAgent } from '../agent/hooks/useDocumentAgent.js';
import type { DocumentAgent } from '../agent/model/contracts.js';
import { createMarkdownWithFreeName } from '../runtime/create-markdown-file.js';

/**
 * What a first save does when the draft's name is already a file on disk.
 * A person's own Save is `exact`, so they are told and choose; a save an agent
 * run depends on is `next-free`, so a leftover file cannot block the run.
 */
type DraftNaming = 'exact' | 'next-free';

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

  // A restored tab has a path but no loaded file yet. Read it now rather than
  // wait for background hydration, which only runs for the active tab.
  const loadMarkdownDocument = useCallback(async (tab: MarkdownWorkspaceTab & { path: string }): Promise<SavedMarkdownWorkspaceTab> => {
    const metadata = await getFileMetadata(tab.path);
    const { content } = await readWorkspaceFile(tab.path);
    setWorkspaceTabs((current) => updateMarkdownTab(current, tab.id, { content, savedContent: content, metadata }));
    return { ...tab, content, savedContent: content, metadata };
  }, [setWorkspaceTabs]);

  const writeMarkdownDocument = useCallback(async (
    tabId: string,
    title: string,
    naming: DraftNaming,
  ): Promise<SavedMarkdownWorkspaceTab> => {
    const found = workspaceTabsRef.current.tabs.find((item) => item.id === tabId);
    if (!found || found.kind !== 'markdown') throw new Error('This document is no longer open.');
    const tab = isUnloadedMarkdownTab(found) ? await loadMarkdownDocument(found) : found;

    if (!isSavedMarkdownTab(tab)) {
      const create = naming === 'next-free' ? createMarkdownWithFreeName : createMarkdownWorkspaceFile;
      const created = await create(tab.threadId, title, tab.content);
      setWorkspaceTabs((current) => updateMarkdownTab(current, tabId, {
        title: created.name,
        path: created.path,
        metadata: created,
        savedContent: tab.content,
      }));
      setFilesVersion((version) => version + 1);
      setChangesVersion((version) => version + 1);
      return { ...tab, title: created.name, path: created.path, metadata: created, savedContent: tab.content };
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
    if (title === tab.title) return { ...tab, metadata, savedContent: content };
    const renamed = await renameMarkdownWorkspaceFile(tab.threadId, sourcePath, title);
    setWorkspaceTabs((current) => reconcileRenamedWorkspacePath(current, sourcePath, renamed));
    setFilesVersion((version) => version + 1);
    setChangesVersion((version) => version + 1);
    return { ...tab, path: renamed.path, title: renamed.name, metadata: renamed, savedContent: content };
  }, [loadMarkdownDocument, setChangesVersion, setFilesVersion, setWorkspaceTabs, workspaceTabsRef]);

  const saveMarkdownDocument = useCallback((tabId: string, title: string): Promise<void> => (
    queueMarkdownWrite(tabId, () => writeMarkdownDocument(tabId, title, 'exact')).then(() => undefined)
  ), [queueMarkdownWrite, writeMarkdownDocument]);

  const readMarkdownDocument = useCallback((tabId: string): MarkdownWorkspaceTab | null => {
    const tab = workspaceTabsRef.current.tabs.find((item) => item.id === tabId);
    return tab?.kind === 'markdown' ? tab : null;
  }, [workspaceTabsRef]);

  const documentAgent = useDocumentAgent({
    read: readMarkdownDocument,
    flush: (tabId) => queueMarkdownWrite(tabId, () => {
      const tab = readMarkdownDocument(tabId);
      return tab
        ? writeMarkdownDocument(tabId, tab.title, 'next-free')
        : Promise.reject(new Error('This document is no longer open.'));
    }),
    adopt: (tabId, content, metadata) => {
      setWorkspaceTabs((current) => updateMarkdownTab(current, tabId, {
        content,
        savedContent: content,
        metadata,
      }));
      setChangesVersion((version) => version + 1);
    },
    rename: (tabId, title) => queueMarkdownWrite(tabId, async () => {
      const tab = workspaceTabsRef.current.tabs.find((item) => item.id === tabId);
      if (!tab || tab.kind !== 'markdown' || !isSavedMarkdownTab(tab)) throw new Error('This document is no longer open.');
      const renamed = await renameMarkdownWorkspaceFile(tab.threadId, tab.path, title);
      setWorkspaceTabs((current) => reconcileRenamedWorkspacePath(current, tab.path, renamed));
      setFilesVersion((version) => version + 1);
      setChangesVersion((version) => version + 1);
      return renamed;
    }),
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
