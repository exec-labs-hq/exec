import { act, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, vi } from 'vitest';
import type { WorkspaceTabsState } from '../../../../../../entities/workspace-tab/model/state.js';
import type { MarkdownWorkspaceTab } from '../../../../../../entities/workspace-tab/model/types.js';
import type { FileMetadata } from '../../../../../../entities/workspace/model/file-metadata.js';
import type { HarnessEventEnvelope } from '../../../../../../../../../packages/core/src/harness-host/protocol.js';
import { useDocumentWriteRuntime, type DocumentWriteRuntime } from '../../../hooks/useDocumentWriteRuntime.js';
import { native } from './document-agent-native-mocks.js';

/**
 * A mounted document runtime over fake native boundaries.
 *
 * Test files must register their own `vi.mock` calls (they are hoisted per
 * file) using the factories in `document-agent-native-mocks.ts`.
 */
export const metadata: FileMetadata = {
  path: '/worktree/untitled.md', name: 'untitled.md', size: 0, modifiedAt: 1,
  language: 'markdown', contentKind: 'text', mode: 'editable',
};
export const draft: MarkdownWorkspaceTab = {
  id: 'doc', kind: 'markdown', title: 'untitled.md', path: null, threadId: 'thread',
  content: '', savedContent: '', metadata: null,
};
export const saved: MarkdownWorkspaceTab = { ...draft, path: metadata.path, metadata };

/** Live view of the mounted runtime; read it after `await mount(...)`. */
export const live = {
  runtime: undefined as unknown as DocumentWriteRuntime,
  tabs: undefined as unknown as WorkspaceTabsState,
  editDocument: (_content: string): void => undefined,
  listener: (_event: HarnessEventEnvelope): void => undefined,
  /** What the fake disk holds for the document. */
  disk: '',
};

const roots: ReturnType<typeof createRoot>[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await act(async () => root.unmount()); });

export async function mount(tab: MarkdownWorkspaceTab): Promise<void> {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.resetAllMocks();
  live.disk = tab.content;
  native.createFile.mockResolvedValue(metadata);
  native.metadata.mockImplementation(async () => ({ ...metadata, size: live.disk.length }));
  native.readFile.mockImplementation(async () => ({ content: live.disk }));
  native.restoreFile.mockImplementation(async (_thread, _path, content) => { live.disk = content; return metadata; });
  native.writeFile.mockImplementation(async (_path, content) => { live.disk = content; return { ...metadata, modifiedAt: 2 }; });
  native.createSession.mockResolvedValue({ binding: { sessionId: 'document-session' } });
  native.close.mockResolvedValue({ op: 'acknowledged' });
  native.listen.mockImplementation(async (callback) => { live.listener = callback; return vi.fn(); });
  native.renameFile.mockImplementation(async (_thread, _path, title) => ({ ...metadata, name: title, path: `/worktree/${title}`, modifiedAt: 2 }));
  native.send.mockResolvedValue({ op: 'acknowledged' });
  native.respond.mockResolvedValue({ op: 'acknowledged' });
  function Harness(): null {
    const [tabs, setTabs] = useState<WorkspaceTabsState>({ tabs: [tab], activeId: tab.id });
    const tabsRef = useRef(tabs);
    tabsRef.current = tabs;
    live.tabs = tabs;
    live.editDocument = (content) => setTabs((current) => ({ ...current, tabs: current.tabs.map((item) => item.id === 'doc' ? { ...item, content } : item) }));
    const [, setFiles] = useState(0);
    const [, setChanges] = useState(0);
    live.runtime = useDocumentWriteRuntime({
      actions: {
        activeThreadId: 'thread', activeThreadIdRef: useRef('thread'),
        openThreadWorkspace: vi.fn(), setFilesVersion: setFiles, setChangesVersion: setChanges,
      },
      tabs: { current: tabsRef, setCurrent: setTabs },
    });
    return null;
  }
  const root = createRoot(document.createElement('div'));
  roots.push(root);
  await act(async () => root.render(<Harness />));
}

export const start = async (): Promise<void> => {
  await act(async () => {
    live.runtime.documentAgent.start({
      tabId: 'doc', instruction: 'Write a brief essay about AI agents.',
      harnessId: 'codex', modelId: 'selected-model', agentLabel: 'Codex',
    });
  });
};

export const emit = (event: HarnessEventEnvelope['event']): void =>
  live.listener({ sessionId: 'document-session', event } as HarnessEventEnvelope);
