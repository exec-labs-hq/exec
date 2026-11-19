// Project Home drafts remain account-scoped; bot composers never receive Swarm controls.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { HarnessComposerProps } from '../../../../features/conversations/composer/model/contracts.js';
import type { TaskComposerProps } from '../../../../features/tasks/public.js';
import { ConsoleComposerRegion } from '../ConsoleComposerRegion.js';
import { ConsoleHomeRegion } from '../ConsoleHomeRegion.js';
import { useConsoleComposerRuntime } from '../runtime/useConsoleComposerRuntime.js';

const seen = vi.hoisted(() => ({ composers: [] as HarnessComposerProps[] }));
vi.mock('../../../../features/orchestration/api/swarm.js', () => ({
  orchestrationGetSwarm: async () => ({ enabled: false }),
  orchestrationSetSwarm: async (_id: string, enabled: boolean) => ({ enabled }),
}));
vi.mock('../../../../features/conversations/composer/components/public.js', () => ({
  HarnessComposer: (props: HarnessComposerProps) => { seen.composers.push(props); return null; },
}));
vi.mock('../../../../features/conversations/public.js', () => ({
  useEnsureHarnessSession: () => ({ ensureHarnessSession: vi.fn(), startFreshHarnessSession: vi.fn() }),
  useSubmitHarnessText: () => ({ submitHarnessText: vi.fn() }),
}));
vi.mock('../../../../features/intelligent-ui/public.js', () => ({
  useLessonVoice: () => ({ teaching: { begin: async () => undefined, settled: async () => undefined, finish: async () => undefined }, progress: null, stop: () => undefined }),
}));
vi.mock('../../../../features/voice/public.js', async () => ({
  isLiveVoiceState: () => false,
  projectOptions: () => [],
  useVoiceTranscriptDelivery: () => ({ openRequest: () => undefined }),
  useVoiceTools: () => undefined,
  VOICE_LABELS: {talk:'Start voice',end:'End call',call:'Voice call.'},
  useVoiceAdmission: () => async () => { throw new Error('not used here'); },
  useVoiceDestination: () => ({
    destination: { kind: 'tasks' }, agentPick: null, chooseAgent: () => undefined, chooseDestination: () => undefined,
  }),
}));
vi.mock('../../../../features/notifications/public.js', () => ({
  useNotificationOpener: () => vi.fn(), NotificationInbox: () => null, TasksNotice: () => null,
}));
vi.mock('../../../../features/tasks/public.js', async () => ({
  ...(await vi.importActual<object>('../../../../features/tasks/public.js')),
  useTaskHarnessSession: () => ({}),
}));
vi.mock('../../../../features/home/public.js', async () => ({
  HomeComposer: (await vi.importActual<typeof import('../../../../features/home/components/HomeComposer.js')>(
    '../../../../features/home/components/HomeComposer.js')).HomeComposer,
  HomePage: ({ composer }: { composer: React.ReactNode }) => composer,
}));
vi.mock('../ConsoleComposerSurface.js', async () => {
  const { TaskComposer } = await vi.importActual<typeof import('../../../../features/tasks/public.js')>(
    '../../../../features/tasks/public.js');
  return {
    ConsoleComposerSurface: ({ task }: { task: { scopeId: string | null; runtime: object } }) => (
      <TaskComposer {...(task.runtime as TaskComposerProps)} scopeId={task.scopeId} layout="docked" reuseActiveConversation={false} />
    ),
  };
});

const agent = { state: { run: null, results: {}, notice: null }, stop: vi.fn() };
function Console({ account, project = false }: { account: string; project?: boolean }) {
  const root = {
    currentUser: { id: account }, harnessReadyByConversation: { current: {} }, routeState: { isLive: true, isHome: true },
    taskRuntimeState: { taskState: { scopeId: 'scope' }, activeTaskConversationId: null }, harnessConversationStates: {},
    homeDraft: { seedPendingComposerDraft: vi.fn(), setHomeAgent: vi.fn(), setHomeRepositoryId: vi.fn(),
      setHomeTerminalAgent: vi.fn(), setHomeWorkMode: vi.fn(), homeAgent: { harnessId: null, modelId: null },
      homeTerminalAgent: null, homeWorkMode: 'free-flow', homeRepositoryId: project ? 'repo' : null, homeComposerFocusRequest: 0 },
    voice: { status: {}, actions: {} }, workspace: { repositories: project ? [{ id: 'repo', name: 'Project' }] : [] }, storageHealth: 'ok',
  };
  const workspace = { activeThread: null, workspaceTabs: { tabs: [], activeId: null }, hasWorkspaceSplit: false,
    primaryWorkspaceTab: null, splitWorkspaceTab: null };
  const conversation = { composerOwnerTab: null, promptDocument: null, promptCanvas: null, activeTask: null,
    activateWorkspaceTab: vi.fn(), composerDockRef: { current: null }, composerDockInsets: null, promptTerminalAgents: [] };
  const shell = { navigate: vi.fn() };
  const composer = useConsoleComposerRuntime({ conversation, root, shell, workspace } as never);
  const ports = { composer, conversation, root, shell, workspace, home: {}, lifecycle: { openTaskConversation: vi.fn() }, document: { documentAgent: agent, canvasAgent: agent },
    canvasComposer: {}, workspaceCommands: {}, taskPanel: { hideComposer: false, composerRightInset: 0 }, askAbout: { items: [], remove: () => undefined, clear: () => undefined, add: () => undefined } } as never;
  return <><ConsoleHomeRegion ports={ports} /><ConsoleComposerRegion ports={ports} /></>;
}

let root: Root;
const show = async (account: string, project = false) => { await act(async () => root.render(<Console account={account} project={project} />)); };
const swarms = () => ['home', 'docked'].map(layout => [...seen.composers].reverse().find(props => props.layout === layout)?.swarm?.enabled);
beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  seen.composers = [];
  root = createRoot(document.createElement('div'));
});
afterEach(async () => { await act(async () => root.unmount()); });

test('Home without a project and the bot dock never offer Swarm across account changes', async () => {
  await show('a');
  expect(swarms()).toEqual([undefined, undefined]);
  await show('b');
  expect(swarms()).toEqual([undefined, undefined]);
  await show('a');
  expect(swarms()).toEqual([undefined, undefined]);
});

test('project Home retains its Swarm option and resets that draft on account changes', async () => {
  await show('a', true);
  await act(async () => { seen.composers.slice(-2).find(props => props.swarm)?.swarm?.onChange(true); });
  expect(swarms()).toEqual([true, undefined]);
  await show('b', true);
  expect(swarms()).toEqual([false, undefined]);
  await show('a', true);
  expect(swarms()).toEqual([false, undefined]);
});
