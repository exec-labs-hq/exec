import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { newArtifactTab, updateArtifactTab } from '../../../../entities/workspace-tab/model/artifact-tabs.js';
import { loadStoredWorkspaceTabs } from '../../../../entities/workspace-tab/model/browser-storage.js';
import { useWorkspaceTabsRuntime } from '../useWorkspaceTabsRuntime.js';

let host: HTMLDivElement;
let root: Root;
let runtime: ReturnType<typeof useWorkspaceTabsRuntime>;
const navigation = { setRouteDirect: vi.fn(), setActiveTaskConversationId: vi.fn() };
const workspace = { setValue: vi.fn() };
function Harness() { runtime = useWorkspaceTabsRuntime({ navigation, workspace }); return null; }

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  localStorage.clear();
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<Harness />));
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); localStorage.clear(); });

test('an update after switching threads changes the inactive cache and persistence only', async () => {
  const tab = newArtifactTab({ artifactId: 'art_1', slug: 'flow', threadId: 'a', title: 'Flow', draft: true });
  await act(async () => runtime.openThreadWorkspace('a'));
  await act(async () => runtime.setWorkspaceTabs({ tabs: [tab], activeId: tab.id }));
  await act(async () => {
    runtime.openThreadWorkspace('b');
    runtime.updateWorkspaceTabsForThread('a', state => updateArtifactTab(state, tab.id, { draft: false, slug: 'saved-flow' }));
  });
  expect(runtime.activeThreadId).toBe('b');
  expect(runtime.workspaceTabs.tabs).toEqual([]);
  expect(loadStoredWorkspaceTabs('a')!.tabs[0]).toMatchObject({ slug: 'saved-flow' });
  await act(async () => runtime.openThreadWorkspace('a'));
  expect(runtime.workspaceTabs.tabs[0]).toMatchObject({ slug: 'saved-flow' });
  expect(runtime.workspaceTabs.tabs[0]).not.toHaveProperty('draft');
});
