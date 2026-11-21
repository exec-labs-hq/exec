// Voice selection stays independent of the screen, while project ports retain their own behavior.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { useConsoleVoiceDestination } from '../useConsoleVoiceDestination.js';
import type * as VoicePublic from '../../../../../features/voice/public.js';

type Options = {
  terminal: { threadId: (repositoryId: string) => string | null; deliver: (agent: { id: string; name: string; icon: string }, text: string, threadId: string) => Promise<void> };
  destination: { kind: string };
  tasks: { scopeId: string | null; openTask: unknown; homeAgent: unknown };
  project: null | { openChat: unknown; pick: unknown; loadSaved: () => Promise<unknown> };
};
const seen = vi.hoisted(() => ({ options: null as unknown, saved: vi.fn(), result: null as unknown, delivery: vi.fn(async () => undefined), record: vi.fn(async (): Promise<void> => undefined), engine: vi.fn(async () => undefined) }));
vi.mock('../../../../../features/voice/public.js', async (importOriginal) => {
  const actual = await importOriginal<typeof VoicePublic>();
  return {
    ...actual,
    useVoiceAdmission: (options: unknown) => { seen.options = options; return async () => { throw new Error('unused'); }; },
  };
});
vi.mock('../../../../../platform/tauri/projects/navigation.js', () => ({ recordRepositoryUserNavigation: seen.record }));
vi.mock('../../../../../platform/tauri/voice-project-agent.js', () => ({ voiceProjectAgentGet: seen.saved }));

const repo = { id: 'r1', name: 'vox' };
const chat = { kind: 'chat', sessionId: 'chat-1', harnessId: 'codex', selectedModelId: 'gpt-5' };
const home = { harnessId: 'pi', modelId: 'm' };

interface Scene {
  isLive?: boolean; thread?: boolean; repository?: typeof repo | null; owner?: unknown;
  userId?: string;
  taskId?: string | null; snapshot?: unknown; ready?: unknown; windowKey?: string | null; live?: boolean;
}
function Harness({ scene }: { scene: Scene }) {
  seen.result = useConsoleVoiceDestination({
    terminalDelivery: seen.delivery,
    conversation: { voiceOwnerTab: scene.owner ?? null, voiceOwnerWindowKey: scene.windowKey ?? null, activeTaskSnapshot: scene.snapshot, activeTaskReady: scene.ready },
    project: { ensure: vi.fn(), startInThread: vi.fn(), submit: vi.fn() },
    root: {
      currentUser: { id: scene.userId ?? 'account-a' },
      workspace: { repositories: [repo, { id: 'r2', name: 'Other' }], threads: [
        { id: 'newest-r1', repositoryId: 'r1', state: 'active', lastActive: 2 },
        { id: 'thread-r2', repositoryId: 'r2', state: 'active', lastActive: 1 },
      ] },
      routeState: { isLive: scene.isLive ?? true },
      taskRuntimeState: { activeTaskConversationId: scene.taskId ?? null, taskState: { scopeId: 'scope' } },
      homeDraft: { homeAgent: home },
      voice: { status: { sessionState: scene.live ? 'listening' : 'idle' } },
    },
    tasks: { ensure: vi.fn(), submit: vi.fn(), changeEngine: seen.engine },
    workspace: { activeThread: scene.thread === false ? null : { id: 't' }, activeRepository: scene.repository === undefined ? repo : scene.repository },
  } as never);
  return null;
}

let root: Root;
const options = (): Options => seen.options as Options;
const show = async (scene: Scene): Promise<void> => { await act(async () => root.render(<Harness scene={scene} />)); };
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  root = createRoot(document.createElement('div'));
  seen.saved.mockReset();
  seen.engine.mockReset().mockResolvedValue(undefined);
  seen.delivery.mockClear();
  seen.record.mockReset().mockResolvedValue(undefined);
});
afterEach(async () => { await act(async () => root.unmount()); });

test('on Home a request goes to Tasks with the agent Home would use, and no project is offered', async () => {
  await show({ isLive: false, owner: chat });
  expect(options().destination).toEqual({ kind: 'tasks' });
  expect(options().tasks).toMatchObject({ scopeId: 'scope', openTask: null, homeAgent: home });
  expect(options().project).toBeNull();
});

test('with a project chat open work still goes to Tasks, and that chat is only what a switch to the project continues', async () => {
  await show({ owner: chat });
  expect(options().destination).toEqual({ kind: 'tasks' });
  expect(options().project?.openChat).toEqual({ conversationId: 'chat-1', agent: { harnessId: 'codex', modelId: 'gpt-5' } });
});

test('a new chat with no session yet is still the target, with no conversation to continue', async () => {
  await show({ owner: { kind: 'chat', sessionId: null, harnessId: null, selectedModelId: null } });
  expect(options().project?.openChat).toEqual({ conversationId: null, agent: null });
});

test('in a project with no chat the call starts in Tasks, but the project stays one pick away', async () => {
  await show({ owner: null });
  expect(options().destination).toEqual({ kind: 'tasks' });
  expect(options().project).not.toBeNull();
});

test('a bot on screen does not change New bot or its agent, and the project is not offered', async () => {
  await show({
    taskId: 'task-9', owner: chat,
    snapshot: { readOnly: false, binding: { harnessId: 'claude_code', selectedModelId: 'sonnet' } },
  });
  expect(options().destination).toEqual({ kind: 'tasks' });
  expect(options().tasks.openTask).toBeNull();
  expect(options().project).toBeNull();
});

test('an archived Task is never continued', async () => {
  await show({ taskId: 'task-9', snapshot: { readOnly: true, binding: { harnessId: 'codex', selectedModelId: null } } });
  expect(options().tasks.openTask).toBeNull();
});

test('a selected bot changes its native engine without changing destination or creating a New bot pick', async () => {
  await show({});
  const current = () => seen.result as ReturnType<typeof useConsoleVoiceDestination>;
  await act(async () => current().chooseDestination({ kind: 'tasks', conversationId: 'owned-bot' }));
  await act(async () => current().pickAgent({ harnessId: 'copilot', modelId: 'chosen' }));
  expect(seen.engine).toHaveBeenCalledExactlyOnceWith('owned-bot', { harnessId: 'copilot', modelId: 'chosen' });
  expect(current().destination).toEqual({ kind: 'tasks', conversationId: 'owned-bot' });
  expect(current().agentPick).toBeNull();
});

test('a retired account cannot change a bot through an old picker callback', async () => {
  await show({ userId: 'account-a' });
  const state = () => seen.result as ReturnType<typeof useConsoleVoiceDestination>;
  await act(async () => state().chooseDestination({ kind: 'tasks', conversationId: 'owned-bot' }));
  const retired = state().pickAgent;
  await show({ userId: 'account-b' });
  await expect(retired({ harnessId: 'copilot', modelId: null })).rejects.toThrow('account is no longer active');
  expect(seen.engine).not.toHaveBeenCalled();
});

test('a browsed bot becoming ready never redirects New bot', async () => {
  await show({ taskId: 'task-9', ready: { binding: { harnessId: 'codex', modelId: 'gpt-5' } } });
  expect(options().tasks.openTask).toBeNull();
});

test('the saved project agent is read for the open project and returned as a plain choice', async () => {
  seen.saved.mockResolvedValue({ repositoryId: 'r1', harnessId: 'codex', modelId: null, updatedAtMs: 1 });
  await show({ owner: chat });
  await expect(options().project?.loadSaved()).resolves.toEqual({ harnessId: 'codex', modelId: null });
  expect(seen.saved).toHaveBeenCalledWith('r1');
  seen.saved.mockResolvedValue(null);
  await expect(options().project?.loadSaved()).resolves.toBeNull();
});

test('the pill New bot agent follows Home and does not inherit a browsed bot agent', async () => {
  const tasksAgent = () => (seen.result as { tasksAgent: unknown }).tasksAgent;
  await show({ isLive: false, owner: chat });
  expect(tasksAgent()).toEqual({ openTask: null, home: home });
  expect(tasksAgent()).toEqual({ openTask: options().tasks.openTask, home: options().tasks.homeAgent });
  const snapshot = { binding: { harnessId: 'claude_code', selectedModelId: 'claude-sonnet-4' }, readOnly: false };
  await show({ taskId: 'task-1', snapshot });
  expect(tasksAgent()).toEqual({ openTask: null, home });
  expect(options().tasks.openTask).toBeNull();
});

test('terminal delivery uses the explicit worktree and requests acknowledged submitted delivery', async () => {
  await show({ owner: chat });
  const agent = { id: 'terminal:curated:antigravity', name: 'AGY', icon: 'antigravity' };
  expect(options().terminal.threadId('r1')).toBe('t');
  expect(options().terminal.threadId('r2')).toBe('thread-r2');
  await chooseProject('r2', 'Other');
  await options().terminal.deliver(agent, 'Read the README', 'thread-r2');
  expect(seen.record).toHaveBeenCalledWith('r2', 'thread-r2');
  expect(seen.delivery).toHaveBeenCalledWith(agent, 'Read the README', 'thread-r2', true, { confirmLaunch: true, background: true });
});

test('a terminal admission from the previous account cannot launch under its replacement', async () => {
  await show({ userId: 'account-a' });
  await chooseProject('r2', 'Other');
  const admitted = options().terminal;
  await show({ userId: 'account-b' });
  await expect(admitted.deliver({ id: 'terminal:curated:antigravity', name: 'AGY', icon: 'antigravity' }, 'x', 'thread-r2')).rejects.toThrow();
  expect(seen.record).not.toHaveBeenCalled();
  expect(seen.delivery).not.toHaveBeenCalled();
});

const terminalAgent = { id: 'terminal:curated:antigravity', name: 'AGY', icon: 'antigravity' };
async function chooseProject(repositoryId: string, repositoryName: string): Promise<void> {
  const state = seen.result as { chooseDestination: (next: { kind: 'project'; repositoryId: string; repositoryName: string }) => void };
  await act(async () => state.chooseDestination({ kind: 'project', repositoryId, repositoryName }));
}

test('native workspace validation must accept the captured project before any terminal staging', async () => {
  await show({ isLive: false }); await chooseProject('r2', 'Other');
  seen.record.mockRejectedValueOnce(new Error('Checkout no longer matches this worktree.'));
  await expect(options().terminal.deliver(terminalAgent, 'x', 'thread-r2')).rejects.toThrow('Checkout no longer matches');
  expect(seen.record).toHaveBeenCalledWith('r2', 'thread-r2');
  expect(seen.delivery).not.toHaveBeenCalled();
});

test('account replacement while native workspace validation waits prevents terminal staging', async () => {
  await show({ userId: 'account-a' }); await chooseProject('r2', 'Other');
  let validated!: () => void;
  seen.record.mockImplementationOnce(() => new Promise<void>(resolve => { validated = resolve; }));
  const sending = options().terminal.deliver(terminalAgent, 'x', 'thread-r2');
  expect(seen.record).toHaveBeenCalledOnce();
  expect(seen.delivery).not.toHaveBeenCalled();
  await show({ userId: 'account-b' }); validated();
  await expect(sending).rejects.toThrow();
  expect(seen.delivery).not.toHaveBeenCalled();
});

test('a later destination change does not retarget an already admitted terminal request', async () => {
  await show({}); await chooseProject('r2', 'Other');
  let validated!: () => void;
  seen.record.mockImplementationOnce(() => new Promise<void>(resolve => { validated = resolve; }));
  const sending = options().terminal.deliver(terminalAgent, 'x', 'thread-r2');
  expect(seen.record).toHaveBeenCalledWith('r2', 'thread-r2');
  await chooseProject('r1', 'vox'); validated(); await sending;
  expect(seen.delivery).toHaveBeenCalledWith(terminalAgent, 'x', 'thread-r2', true, { confirmLaunch: true, background: true });
});

test('when personal bots exist Voice selects the last-used bot by default and remembers delegated selections per account', async () => {
  localStorage.clear();
  const bots = [
    { conversationId: 'bot-recent', scopeId: 'scope', title: 'Recent Bot', purpose: 'personal' as const, state: 'idle' as const, updatedAt: 20, archivedAt: null },
    { conversationId: 'bot-older', scopeId: 'scope', title: 'Older Bot', purpose: 'personal' as const, state: 'idle' as const, updatedAt: 10, archivedAt: null },
  ];
  function WithBots({ userId = 'account-a', live = false, list = bots }: { userId?: string; live?: boolean; list?: typeof bots }) {
    seen.result = useConsoleVoiceDestination({
      terminalDelivery: seen.delivery,
      conversation: { voiceOwnerTab: null, voiceOwnerWindowKey: null, activeTaskSnapshot: undefined, activeTaskReady: undefined },
      project: { ensure: vi.fn(), startInThread: vi.fn(), submit: vi.fn() },
      root: {
        currentUser: { id: userId },
        workspace: { repositories: [repo], threads: [{ id: 't', repositoryId: 'r1', state: 'active', lastActive: 1 }] },
        routeState: { isLive: true },
        voice: { status: { sessionState: live ? 'listening' : 'idle' } },
        taskRuntimeState: { activeTaskConversationId: null, taskState: { scopeId: 'scope', tasks: list } },
        homeDraft: { homeAgent: home, setHomeAgent: vi.fn() },
      },
      tasks: { ensure: vi.fn(), submit: vi.fn() },
      workspace: { activeThread: null, activeRepository: null },
    } as never);
    return null;
  }
  await act(async () => root.render(<WithBots />));
  expect(options().destination).toEqual({ kind: 'tasks', conversationId: 'bot-recent' });

  // Live calls keep their selected default bot stable even if sidebar summaries reorder mid-call.
  await act(async () => root.render(<WithBots live list={bots} />));
  await act(async () => root.render(<WithBots live list={[bots[1]!, bots[0]!]} />));
  expect(options().destination).toEqual({ kind: 'tasks', conversationId: 'bot-recent' });

  // Choosing or delegating to another bot remembers it as Last used for this account on future calls.
  const controls = seen.result as { chooseDestination: (d: { kind: 'tasks'; conversationId: string }) => void };
  await act(async () => controls.chooseDestination({ kind: 'tasks', conversationId: 'bot-older' }));
  await act(async () => root.unmount());
  root = createRoot(document.createElement('div'));
  await act(async () => root.render(<WithBots />));
  expect(options().destination).toEqual({ kind: 'tasks', conversationId: 'bot-older' });

  // Another account does not inherit account-a's last-used bot.
  await act(async () => root.render(<WithBots userId="account-b" list={[bots[0]!]} />));
  expect(options().destination).toEqual({ kind: 'tasks', conversationId: 'bot-recent' });
  localStorage.clear();
});

test('working in a chat\'s own window starts Voice in that project, continuing that chat with its agent and model', async () => {
  const windowChat = { kind: 'chat', sessionId: 'win-chat', harnessId: 'claude_code', selectedModelId: 'opus' };
  await show({ isLive: false, owner: windowChat, windowKey: 'tab-aaaaaaaaaaaa' });
  expect(options().destination).toEqual({ kind: 'project', repositoryId: 'r1', repositoryName: 'vox' });
  expect(options().project?.openChat).toEqual({ conversationId: 'win-chat', agent: { harnessId: 'claude_code', modelId: 'opus' } });
});

test('a window focused during a call does not move the call', async () => {
  const windowChat = { kind: 'chat', sessionId: 'win-chat', harnessId: 'claude_code', selectedModelId: 'opus' };
  await show({});
  await act(async () => root.unmount());
  root = createRoot(document.createElement('div'));
  await show({ owner: windowChat, windowKey: 'tab-aaaaaaaaaaaa', live: true });
  expect(options().destination).toEqual({ kind: 'tasks' });
});
