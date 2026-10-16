import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { loadStoredWorkspaceTabs } from '../../../entities/workspace-tab/model/browser-storage.js';
import { newArtifactTab } from '../../../entities/workspace-tab/model/artifact-tabs.js';
import { useWorkspaceTabsRuntime } from '../../workspace/hooks/useWorkspaceTabsRuntime.js';
import { useArtifactTabCommands } from '../runtime/useArtifactTabCommands.js';

const native = vi.hoisted(() => ({ rename: vi.fn(), restore: vi.fn(), list: vi.fn() }));
vi.mock('../../../platform/tauri/artifacts.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../platform/tauri/artifacts.js')>(),
  artifactProjectRename: native.rename, artifactProjectRestore: native.restore, artifactProjectList: native.list,
}));
vi.mock('../../../platform/tauri/events.js', () => ({ on: async () => () => {} }));

let host: HTMLDivElement;
let root: Root;
let tabs: ReturnType<typeof useWorkspaceTabsRuntime>;
let commands: ReturnType<typeof useArtifactTabCommands>;
const original = newArtifactTab({ artifactId: 'art_1', slug: 'flow', threadId: 'a', title: 'Flow', versionId: 'v1' });

function Harness({ accountId = 'one' }: { accountId?: string }) {
  tabs = useWorkspaceTabsRuntime({ navigation: { setRouteDirect: vi.fn(), setActiveTaskConversationId: vi.fn() },
    workspace: { setValue: vi.fn() } });
  const options = { ...tabs, accountId, setRouteDirect: vi.fn(), setWorkspaceRailVisibility: vi.fn(),
    setWorkspaceSplit: vi.fn(), onError: vi.fn() };
  commands = useArtifactTabCommands(options);
  return null;
}

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.resetAllMocks(); localStorage.clear();
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<Harness />));
  await act(async () => tabs.openThreadWorkspace('a'));
  await act(async () => tabs.setWorkspaceTabs({ tabs: [original], activeId: original.id }));
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); localStorage.clear(); });

function pendingMutation(action: 'rename' | 'restore') {
  let finish!: (value: unknown) => void;
  native[action].mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  const pending = action === 'rename'
    ? commands.renameArtifactTab(original.id, 'Renamed')
    : commands.restoreArtifactVersion(original.id, 'v1');
  return { pending, finish: () => finish({ title: 'Renamed', id: 'v3' }) };
}

test.each(['rename', 'restore'] as const)('%s reconciles the original inactive thread and its stored cache', async action => {
  const mutation = pendingMutation(action);
  await act(async () => tabs.openThreadWorkspace('b'));
  await act(async () => { mutation.finish(); await mutation.pending; });
  expect(tabs.activeThreadId).toBe('b');
  expect(tabs.workspaceTabs.tabs).toEqual([]);
  const change = action === 'rename' ? { title: 'Renamed' } : { versionId: null };
  expect(tabs.workspaceTabsByThreadRef.current.a!.tabs[0]).toMatchObject(change);
  expect(loadStoredWorkspaceTabs('a')!.tabs[0]).toMatchObject(change);
  await act(async () => tabs.openThreadWorkspace('a'));
  expect(tabs.workspaceTabs.tabs[0]).toMatchObject(change);
});

test.each(['rename', 'restore'] as const)('%s from a previous account lifetime cannot update the current tabs', async action => {
  const mutation = pendingMutation(action);
  await act(async () => root.render(<Harness accountId="two" />));
  await act(async () => root.render(<Harness accountId="one" />));
  await act(async () => { mutation.finish(); await mutation.pending; });
  expect(tabs.workspaceTabs.tabs).toEqual([original]);
  expect(loadStoredWorkspaceTabs('a')!.tabs).toEqual([original]);
});

test('a successful rename uses the persisted title when the artifact is reopened', async () => {
  let persistedTitle = original.title;
  native.rename.mockImplementation(async ({ title }: { title: string }) => {
    persistedTitle = title;
    return { title };
  });
  native.list.mockImplementation(async () => ({ artifacts: [{ artifactId: original.artifactId,
    slug: original.slug, title: persistedTitle, draft: false, missing: false }] }));
  await act(async () => commands.renameArtifactTab(original.id, 'Renamed'));
  expect(tabs.workspaceTabs.tabs[0]).toMatchObject({ title: 'Renamed' });
  await act(async () => tabs.setWorkspaceTabs({ tabs: [], activeId: '' }));
  await act(async () => commands.openArtifactTab(original.slug, original.artifactId));
  expect(tabs.workspaceTabs.tabs.find(tab => tab.kind === 'artifact')).toMatchObject({ title: 'Renamed' });
});
