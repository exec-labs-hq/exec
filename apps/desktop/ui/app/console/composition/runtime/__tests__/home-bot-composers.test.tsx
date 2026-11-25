import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, test, vi } from 'vitest';
import { HomeComposer } from '../../../../../features/home/public.js';
import { TaskComposer, useTaskHarnessSession, type TaskComposerRuntimeProps } from '../../../../../features/tasks/public.js';
import { makeReady, snapshot } from '../../../../../features/tasks/__tests__/personal-session-fixture.js';
import type { TerminalPromptAgent } from '../../../../../features/terminal/public.js';
import type { ComposerDraftAck } from '../../../../../features/conversations/public.js';
import { useConsolePromptDestination } from '../useConsolePromptDestination.js';

const native = vi.hoisted(() => ({ send: vi.fn(), open: vi.fn() }));
vi.mock('../../../../../platform/tauri/harness/sessions.js', async importOriginal => ({
  ...(await importOriginal<typeof import('../../../../../platform/tauri/harness/sessions.js')>()),
  sendHarnessText: native.send,
}));
vi.mock('../../../../../platform/tauri/harness/conversations.js', async importOriginal => ({
  ...(await importOriginal<typeof import('../../../../../platform/tauri/harness/conversations.js')>()),
  openHarnessConversation: native.open,
}));

const inventory = vi.hoisted(() => ({
  items: [] as unknown[],
  codex: [{ harnessId: 'codex', displayName: 'Codex', readiness: 'ready', enabled: true,
    capabilities: { commandDiscovery: 'none', executableCommands: false }, models: [{ id: 'model', displayName: 'Model' }] }],
}));
vi.mock('../../../../../features/agents/public.js', async importOriginal => ({
  ...(await importOriginal<typeof import('../../../../../features/agents/public.js')>()),
  useReadyHarnesses: () => ({ items: inventory.items, status: 'ready' }),
}));
vi.mock('../../../../../features/orchestration/public.js', () => ({
  useConversationSwarm: () => ({}),
  useSwarmAvailability: () => ({}),
}));
vi.mock('../../../../../features/tasks/components/BotProjectPicker.js', () => ({ BotProjectPicker: () => null }));

const text = 'Summarize the notes';
const path = '/example/notes.md';
const paste = 'Supporting details. '.repeat(16).trim();
const pasteName = 'Pasted text.txt';
const botContext = [{ id: 'bot-context', label: 'Bot notes', detail: 'Bot notes', text: 'Unrelated bot notes' }];
const model = { id: 'model', displayName: 'Model', isDefault: true };
const terminal = { id: 'terminal:codex', name: 'Terminal Codex', icon: 'codex', acceptsLaunchPrompt: true };
const terminals = [terminal];
const repos = [{ id: 'project', name: 'Project' }];
const bots = [{ conversationId: 'bot', title: 'Bot', purpose: 'personal', updatedAt: 1 }];
const noop = () => {};
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let cleanup: (() => Promise<void>) | undefined;
afterEach(async () => { await cleanup?.(); cleanup = undefined; vi.useRealTimers(); });

async function mount() {
  const host = document.createElement('div');
  document.body.append(host);
  const view = createRoot(host);
  cleanup = async () => { await act(async () => view.unmount()); host.remove(); };
  const state = { active: { current: null as string | null }, account: 'account', route: 'home', mountedBot: true,
    homeHarness: 'codex' as string | null, project: null as string | null, terminal: null as TerminalPromptAgent | null };
  const acks = vi.fn();
  const onContextConsumed = vi.fn();
  const startTerminal = vi.fn();
  const submit = native.send.mockReset().mockResolvedValue({ op: 'acknowledged' });
  native.open.mockImplementation(async (id: string) => snapshot(id));
  const ensure = vi.fn<TaskComposerRuntimeProps['onEnsureTaskSession']>();
  const initialReady = makeReady('bot');
  const ready = { ...initialReady, binding: { ...initialReady.binding, harnessId: 'codex', modelId: model.id }, models: [model] };
  const cache = { current: {} as Record<string, typeof ready> };
  let navigationIntent = 0;
  let waitForOpen: Promise<void> = Promise.resolve();
  const openTask = vi.fn(async (id: string, keepOpening?: () => boolean) => {
    await waitForOpen;
    if (keepOpening?.() === false) return 'superseded' as const;
    state.active.current = id;
    state.route = 'live';
    inventory.items = inventory.codex;
    publish();
    return 'opened' as const;
  });
  function Surfaces() {
    const live = state.route === 'live';
    const routing = useConsolePromptDestination({
      root: { currentUser: { id: state.account }, route: state.route, routeState: { isLive: live, isHome: state.route === 'home' },
        workspace: { repositories: repos },
        taskRuntimeState: { activeTaskConversationId: state.active.current, activeTaskConversationRef: state.active,
          taskState: { loaded: true, tasks: bots, nextCursor: null }, loadMoreTasks: noop },
        homeDraft: { homeRepositoryId: state.project, homeBotId: null, chooseHomeBot: noop, prepareRepositoryWork: noop },
      },
      shell: { workspaceLoaded: true }, workspace: { activeRepository: null }, openTask,
    } as unknown as Parameters<typeof useConsolePromptDestination>[0]);
    const handoff = routing.handoff;
    const session = useTaskHarnessSession({
      userId: state.account, navigationKey: JSON.stringify([state.route, state.active.current]),
      captureNavigation: () => {
        const intent = ++navigationIntent;
        return { current: () => intent === navigationIntent };
      },
      activeTaskConversationId: state.active.current, activeTaskPurpose: 'personal',
      activeTaskReady: ready, activeTaskSnapshot: undefined, activeTaskConversationRef: state.active,
      harnessReadyByConversation: cache,
      refreshTasks: async () => {}, resumeManagedConversation: async () => ready,
      setActiveTaskConversationId: noop, setActiveThreadId: noop, setRestoredConversationSnapshots: noop,
      setRouteDirect: noop, setTaskWorkspaceError: noop,
    });
    ensure.mockImplementation(session.ensureTaskHarnessSession);
    const runtime: TaskComposerRuntimeProps = {
      accountId: state.account, activeTaskConversationId: state.active.current, activeTaskPurpose: 'personal',
      activeTaskReady: ready, activeTaskSnapshot: undefined, activeTaskConversationState: undefined, storageStalled: false,
      onLoadModels: async () => [model], onEnsureTaskSession: ensure, onSubmitText: session.submitTaskHarnessText,
      onInvokeCommand: vi.fn(), onInterrupt: vi.fn(), onOpenAgentSettings: noop, workspaceSelector: routing.workspaceSelector,
      promptHandoff: handoff && {
        ...handoff,
        onDraftRequestHandled: (ack: ComposerDraftAck) => { acks(ack); return handoff.onDraftRequestHandled?.(ack); },
      },
    };
    return <>
      <section data-surface="home" hidden={live}>
        <HomeComposer taskRuntime={runtime} missingDestination={null} onOpenProject={noop}
          repositories={repos} selectedRepositoryId={state.project} selectedBotId={state.project ? null : 'bot'}
          focusRequest={0} homeAgent={{ harnessId: state.homeHarness, modelId: null }} homeTerminalAgent={state.terminal}
          homeWorkMode="free-flow" terminalAgents={terminals} setHomeAgent={noop} setHomeRepositoryId={noop}
          setHomeTerminalAgent={update => { state.terminal = update(state.terminal); }} setHomeWorkMode={noop}
          onStartTerminalAgentFlow={startTerminal} onStartLoop={noop} onStartFreeFlow={noop}
          onStartBotFlow={routing.sendToBot}
        />
      </section>
      {live && state.mountedBot && <section data-surface="bot">
        <TaskComposer {...runtime} layout="docked" reuseActiveConversation
          contextItems={botContext} onContextConsumed={onContextConsumed} />
      </section>}
    </>;
  }
  function publish() { view.render(<Surfaces />); }
  const render = () => act(async () => publish());
  const home = () => host.querySelector<HTMLElement>('[data-surface="home"]')!;
  const bot = () => host.querySelector<HTMLElement>('[data-surface="bot"]')!;
  const input = () => home().querySelector<HTMLTextAreaElement>('textarea')!;
  const fill = async (value: string, attach = false) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input(), value);
    input().dispatchEvent(new Event('input', { bubbles: true }));
    if (attach) {
      for (const value of [path, paste]) {
        const clipboardData = new DataTransfer();
        clipboardData.setData('text/plain', value);
        input().dispatchEvent(new ClipboardEvent('paste', { bubbles: true, clipboardData }));
      }
    }
  });
  const send = () => act(async () => { input().form!.requestSubmit(); });
  const click = (element: HTMLElement) => act(async () => { element.click(); });
  const agent = () => home().querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]')!;
  const modeTab = (label: string) => home().querySelector<HTMLButtonElement>(`[role="radio"][aria-label="${label}"]`)!;
  const terminalRow = () => [...home().querySelectorAll<HTMLButtonElement>('button[role="option"]')]
    .find(button => button.textContent?.includes(terminal.name))!;
  await render();
  function pauseOpening() {
    let resume!: () => void;
    waitForOpen = new Promise<void>(resolve => { resume = resolve; });
    return () => act(async () => { resume(); });
  }
  return { acks, bot, click, ensure, fill, input, onContextConsumed, openTask, pauseOpening, render, send, startTerminal, state, submit, agent, modeTab, terminalRow };
}

test('only the mounted destination applies the draft, preserving both attachment types after a lost reply', async () => {
  inventory.items = inventory.codex;
  const app = await mount();
  app.submit.mockRejectedValueOnce(new Error('Reply lost'));
  await app.fill(text, true);
  await app.send();
  expect(app.acks.mock.calls).toEqual([[{ id: expect.any(Number), status: 'applied' }]]);
  expect(app.input().value).toBe('');
  expect(app.bot().querySelector('textarea')?.value).toBe(text);
  expect(app.bot().textContent).toContain('notes.md');
  expect(app.bot().textContent).toContain(pasteName);
  const retry = [...document.body.querySelectorAll<HTMLButtonElement>('[data-exec-toast] button, [data-exec-standalone-toast] button')]
    .find(button => button.textContent === 'Try again')!;
  await app.click(retry);
  expect(app.submit).toHaveBeenCalledTimes(2);
  for (const attempt of app.submit.mock.calls) {
    expect(attempt[0]).toBe('bot');
    expect(attempt[1]).toContain(path);
    expect(attempt[1]).not.toContain(botContext[0]!.text);
    expect(attempt[2]).toMatchObject([{ text: paste }]);
  }
  expect(app.submit.mock.calls[0]?.[6]).toEqual({ requestId: expect.any(String),
    expectedHarnessId: 'codex', expectedModelId: model.id, expectedBindingGeneration: 1 });
  expect(app.submit.mock.calls[1]).toEqual(app.submit.mock.calls[0]);
  expect(app.onContextConsumed).not.toHaveBeenCalled();
  expect(app.ensure.mock.calls.map(([request]) => request)).toEqual([
    { conversationId: 'bot', harnessId: 'codex', modelId: 'model' },
    { conversationId: 'bot', harnessId: 'codex', modelId: 'model' },
  ]);
});

test('without a mounted bot the transfer expires and the source draft stays editable', async () => {
  vi.useFakeTimers();
  inventory.items = inventory.codex;
  const app = await mount();
  app.state.mountedBot = false;
  await app.fill(text);
  await app.send();
  expect(app.acks).not.toHaveBeenCalled();
  expect(app.input().value).toBe(text);
  await act(async () => { await vi.runAllTimersAsync(); });
  app.state.mountedBot = true;
  await app.render();
  expect(app.input().value).toBe(text);
  expect(app.bot().querySelector('textarea')?.value).toBe('');
  expect(app.submit).not.toHaveBeenCalled();
});

test('a Home bot capture sends even with no Home harness available', async () => {
  inventory.items = [];
  const app = await mount();
  app.state.homeHarness = null;
  await app.render();
  await app.fill(text, true);
  await app.send();
  expect(app.openTask).toHaveBeenCalledTimes(1);
  expect(app.submit).toHaveBeenCalledTimes(1);
});

test('switching from a project with a Terminal agent to a bot sends the original draft to the bot', async () => {
  inventory.items = inventory.codex;
  const app = await mount();
  app.state.project = 'project';
  await app.render();
  await app.click(app.agent());
  // The prompt box lists one kind at a time; Terminal agents sit behind the Terminal tab.
  await app.click(app.modeTab('Terminal'));
  await app.click(app.terminalRow());
  expect(app.state.terminal?.id).toBe(terminal.id);
  app.state.project = null;
  await app.render();
  await app.fill(text, true);
  await app.send();
  expect(app.startTerminal).not.toHaveBeenCalled();
  expect(app.submit).toHaveBeenCalledExactlyOnceWith('bot', expect.stringContaining(path),
    [expect.objectContaining({ text: paste })], expect.any(String), undefined, null, expect.any(Object));
});

test('finishing a slow transfer leaves any newer Home edits intact', async () => {
  inventory.items = inventory.codex;
  const app = await mount();
  const resume = app.pauseOpening();
  await app.fill(text, true);
  await app.send();
  await app.fill('A second draft');
  await resume();
  expect(app.input().value).toBe('A second draft');
  expect(app.submit.mock.calls[0]?.[1]).toContain(text);
});
