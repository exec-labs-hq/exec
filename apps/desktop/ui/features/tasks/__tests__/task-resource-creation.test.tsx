import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createTaskBrowser } from '../../../platform/tauri/browser-task.js';
import { releaseTaskBrowserAdmissions, releaseTaskBrowserPages } from '../../workspace/browser/public.js';
import { initialPanelState } from '../model/resource-panel-types.js';
import { useTaskBrowserPages } from '../runtime/useTaskBrowserPages.js';
import { useTaskResourceCreation } from '../runtime/useTaskResourceCreation.js';
import { useTaskResourcePanel } from '../runtime/useTaskResourcePanel.js';

vi.mock('../../../platform/tauri/browser-task.js', () => ({ createTaskBrowser: vi.fn() }));
vi.mock('../../workspace/browser/public.js', () => ({
  releaseTaskBrowserAdmissions: vi.fn(), releaseTaskBrowserPages: vi.fn(),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const admission: Awaited<ReturnType<typeof createTaskBrowser>> = {
  resourceId: 'browser:test',
  tab: { id: 'browser:test', kind: 'browser', webviewLabel: 'browser-test', title: 'New tab', url: '', agentOwned: false },
};
const adoptTab = vi.fn(() => true);
let pressNewBrowser: (() => void) | undefined;
let root: Root;

function Harness({ commit = false }: { commit?: boolean }): null {
  const panel = useTaskResourcePanel({ accountId: 'account', conversationId: 'chat', storage: null });
  useTaskBrowserPages(panel.state.entries);
  const controller = commit ? panel : { state: initialPanelState, adoptTab };
  const { actions } = useTaskResourceCreation('thread', controller, () => undefined);
  pressNewBrowser = actions?.onNewBrowser;
  return null;
}

beforeEach(() => {
  vi.clearAllMocks();
  root = createRoot(document.createElement('div'));
});
const unmount = () => act(() => root.render(null));
afterEach(() => act(() => root.unmount()));

test('an accepted Browser admission is released when its owning Bot unmounts before adoption commits', async () => {
  vi.mocked(createTaskBrowser).mockResolvedValueOnce(admission);
  await act(async () => root.render(<Harness />));
  await act(async () => pressNewBrowser!());
  expect(adoptTab).toHaveBeenCalledExactlyOnceWith(admission.tab, 'browser', admission.resourceId, { sessionOnly: true });
  expect(releaseTaskBrowserAdmissions).not.toHaveBeenCalled();
  await unmount();
  expect(releaseTaskBrowserAdmissions).toHaveBeenCalledExactlyOnceWith([admission.tab.webviewLabel]);
});

test('a Browser admission that arrives after its Bot unmounts is released without opening a tab', async () => {
  let finish!: (result: typeof admission) => void;
  vi.mocked(createTaskBrowser).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await act(async () => root.render(<Harness />));
  await act(async () => pressNewBrowser!());
  await unmount();
  await act(async () => finish(admission));
  expect(adoptTab).not.toHaveBeenCalled();
  expect(releaseTaskBrowserAdmissions).toHaveBeenCalledExactlyOnceWith([admission.tab.webviewLabel]);
});

test('the Bot panel owns release after a Browser tab commits', async () => {
  vi.mocked(createTaskBrowser).mockResolvedValueOnce(admission);
  await act(async () => root.render(<Harness commit />));
  await act(async () => pressNewBrowser!());
  await unmount();
  expect(releaseTaskBrowserAdmissions).not.toHaveBeenCalled();
  expect(releaseTaskBrowserPages).toHaveBeenCalledExactlyOnceWith([admission.tab.webviewLabel]);
});
