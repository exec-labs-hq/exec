import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { newArtifactTab } from '../../../../../entities/workspace-tab/model/artifact-tabs.js';
import { useConsoleDocumentRuntime } from '../useConsoleDocumentRuntime.js';

const ports = vi.hoisted(() => ({ renameArtifact: vi.fn(), genericRename: vi.fn(), error: vi.fn() }));
vi.mock('../../../../../features/projects/public.js', () => ({ useDestructiveWorkspaceActions: () => ({}) }));
vi.mock('../../../../../features/workspace/public.js', () => ({
  useTabDetachHost: () => ({ detachTab: async () => undefined, returnTab: async () => undefined }),
  isGenericDetachable: () => false,
  useDocumentWriteRuntime: () => ({ documentAgent: { state: { run: null }, stop: vi.fn() },
    documentAgentRef: { current: { settleForThreads: vi.fn() } } }),
  useWorkspaceTabLifecycle: () => ({ renameWorkspaceTab: ports.genericRename, closeWorkspaceTab: vi.fn() }),
}));
vi.mock('../useConsoleCanvasAgent.js', () => ({ useConsoleCanvasAgent: () => ({ canvasAgent: {}, canvasAgentRef: { current: {} } }) }));
vi.mock('../../../../../features/terminal/public.js', () => ({ closeTerminalThread: vi.fn(), suspendTerminalThread: vi.fn() }));
vi.mock('../../../../../platform/tauri/voice.js', () => ({ unbindVoiceConversation: vi.fn() }));

let host: HTMLDivElement;
let root: Root;
let documents: ReturnType<typeof useConsoleDocumentRuntime>;
const artifact = newArtifactTab({ artifactId: 'art_1', slug: 'flow', threadId: 'thread', title: 'Flow' });
function Harness() {
  const state = { tabs: [artifact], activeId: artifact.id };
  documents = useConsoleDocumentRuntime({
    conversation: {}, root: { workspace: {}, voice: { actions: {} } },
    shell: { setRepositoryFlowError: ports.error },
    workspace: { workspaceTabs: state, workspaceTabsRef: { current: state }, activeThread: null },
    workspaceCommands: { renameArtifactTab: ports.renameArtifact },
  } as never);
  return null;
}
beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.resetAllMocks();
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<Harness />));
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

test('the tab-menu rename callback persists an artifact through its domain command', async () => {
  ports.renameArtifact.mockResolvedValue(undefined);
  await act(async () => documents.renameWorkspaceTab(artifact.id, 'Renamed'));
  expect(ports.renameArtifact).toHaveBeenCalledExactlyOnceWith(artifact.id, 'Renamed');
  expect(ports.genericRename).not.toHaveBeenCalled();
});

test('a failed tab-menu artifact rename reports recovery copy', async () => {
  ports.renameArtifact.mockRejectedValue(new Error('unavailable'));
  await act(async () => documents.renameWorkspaceTab(artifact.id, 'Renamed'));
  expect(ports.error).toHaveBeenCalledWith('The artifact title could not be saved. Try again.');
  expect(ports.genericRename).not.toHaveBeenCalled();
});
