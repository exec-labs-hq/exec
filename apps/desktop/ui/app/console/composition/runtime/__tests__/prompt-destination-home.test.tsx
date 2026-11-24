import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { useConsolePromptDestination } from '../useConsolePromptDestination.js';
import type { ComponentProps } from 'react';
import type { BotProjectPicker } from '../../../../../features/tasks/components/BotProjectPicker.js';

type PickerProps = ComponentProps<typeof BotProjectPicker>;
const seen = vi.hoisted(() => ({ picker: null as PickerProps | null }));
vi.mock('../../../../../features/tasks/public.js', () => ({
  BotProjectPicker: (props: PickerProps) => { seen.picker = props; return null; },
}));

const bot = (id: string, updatedAt: number) => ({ conversationId: id, title: id, purpose: 'personal', updatedAt });
let host: HTMLDivElement;
let view: Root;
let current: ReturnType<typeof useConsolePromptDestination>;
let tasks: ReturnType<typeof bot>[];
let loaded: boolean;
let chosen: string | null;
let live: boolean;
let accountId: string;
let workspaceLoaded: boolean;
let repositories: { id: string; name: string }[];
const chooseHomeBot = vi.fn();
const openTask = vi.fn();
const active = { current: null as string | null };

function Probe(): React.ReactNode {
  const ports = {
    root: { currentUser: { id: accountId }, routeState: { isLive: live, isHome: !live }, workspace: { repositories },
      taskRuntimeState: { activeTaskConversationId: live ? active.current : null, activeTaskConversationRef: active,
        taskState: { loaded, tasks, nextCursor: null }, loadMoreTasks: vi.fn() },
      homeDraft: { homeRepositoryId: null, homeBotId: chosen, chooseHomeBot, prepareRepositoryWork: vi.fn() } },
    shell: { workspaceLoaded, captureExplicitThreadAction: () => ({ current: () => true }), confirmLeave: vi.fn(), navigateAfterLeaveConfirmed: vi.fn() },
    workspace: { activeRepository: null }, openTask,
  } as unknown as Parameters<typeof useConsolePromptDestination>[0];
  current = useConsolePromptDestination(ports);
  return current.workspaceSelector({ open: true, onOpenChange: vi.fn(), compact: false,
    draft: { text: '', attachments: [] }, getDraft: () => ({ text: '', attachments: [] }), agent: { harnessId: 'codex', modelId: null } });
}
const render = () => act(async () => view.render(<Probe />));
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.clearAllMocks();
  tasks = [bot('old', 10), bot('new', 20)]; loaded = true; chosen = null; live = false; accountId = 'account'; workspaceLoaded = true; repositories = []; active.current = null;
  host = document.createElement('div'); document.body.append(host); view = createRoot(host);
});
afterEach(async () => { await act(async () => view.unmount()); host.remove(); });

test('Home defaults to the latest bot and shows it as selected without opening anything', async () => {
  await render();
  expect(current.home).toMatchObject({ kind: 'bot', id: 'new' });
  expect(seen.picker?.selectedBotId).toBe('new');
  expect(openTask).not.toHaveBeenCalled();
});

test('choosing a bot on Home only changes the destination', async () => {
  await render();
  act(() => seen.picker!.onChooseBot('old'));
  expect(chooseHomeBot).toHaveBeenCalledExactlyOnceWith('old');
  expect(openTask).not.toHaveBeenCalled();
});

test('with no bots and no project Home has nowhere to send, and says why', async () => {
  tasks = [];
  await render();
  expect(current.home).toMatchObject({ kind: 'none', reason: 'nothing-yet' });
  expect(seen.picker?.selectedBotId).toBeNull();
});

test('a bot that is no longer listed falls back to the next latest', async () => {
  chosen = 'archived';
  await render();
  expect(current.home).toMatchObject({ kind: 'bot', id: 'new' });
});

test('sending from Home resolves after an applied acknowledgment and consumes it once', async () => {
  openTask.mockImplementation(async (id: string) => { active.current = id; live = true; return 'opened'; });
  await render();
  const settled = vi.fn();
  let send!: Promise<boolean>;
  await act(async () => { send = current.sendToBot('new', { text: 'Hello', attachments: [] }).then(value => { settled(value); return value; }); });
  await render();
  expect(settled).not.toHaveBeenCalled();
  const request = current.handoff!.draftRequest!;
  const acknowledge = current.handoff!.onDraftRequestHandled!;
  expect(request.text).toBe('Hello');
  await act(async () => {
    expect(acknowledge({ id: request.id, status: 'applied' })).toBe('submit');
    expect(acknowledge({ id: request.id, status: 'applied' })).toBeUndefined();
  });
  await expect(send).resolves.toBe(true);
});

test.each(['navigation', 'ownership', 'stale'] as const)('a %s change settles the transfer without submitting', async reason => {
  openTask.mockImplementation(async (id: string) => { active.current = id; live = true; return 'opened'; });
  await render();
  let send!: Promise<boolean>;
  await act(async () => { send = current.sendToBot('new', { text: 'Hello', attachments: [] }); });
  await render();
  const request = current.handoff!.draftRequest!;
  const acknowledge = current.handoff!.onDraftRequestHandled!;
  if (reason === 'stale') await act(async () => { acknowledge({ id: request.id, status: 'stale' }); });
  if (reason === 'ownership') { accountId = 'changed'; await render(); }
  if (reason === 'navigation') { active.current = 'old'; await render(); }
  await expect(send).resolves.toBe(false);
  await act(async () => { expect(acknowledge({ id: request.id, status: 'applied' })).toBeUndefined(); });
  expect(current.handoff).toBeUndefined();
});

test('a bot that cannot be opened keeps the draft on Home', async () => {
  openTask.mockResolvedValue('unavailable');
  await render();
  await expect(current.sendToBot('new', { text: 'Hello', attachments: [] })).resolves.toBe(false);
});

test('Home waits for projects after an empty bot list hydrates', async () => {
  tasks = [];
  workspaceLoaded = false;
  await render();
  expect(current.home).toEqual({ kind: 'loading' });
  workspaceLoaded = true;
  repositories = [{ id: 'project', name: 'Project' }];
  await render();
  expect(current.home).toEqual({ kind: 'none', reason: 'choose' });
});

test('a newer Home send retires an overlapping open and owns the only transferable draft', async () => {
  let finishFirst!: (value: 'opened') => void;
  let finishSecond!: (value: 'opened') => void;
  openTask.mockReturnValueOnce(new Promise(resolve => { finishFirst = resolve; }))
    .mockReturnValueOnce(new Promise(resolve => { finishSecond = resolve; }));
  await render();
  let first!: Promise<boolean>;
  let second!: Promise<boolean>;
  act(() => {
    first = current.sendToBot('new', { text: 'First', attachments: [] });
    second = current.sendToBot('new', { text: 'Second', attachments: [] });
  });
  expect(openTask.mock.calls[0]![1]()).toBe(false);
  expect(openTask.mock.calls[1]![1]()).toBe(true);
  await expect(first).resolves.toBe(false);
  await act(async () => { finishFirst('opened'); });
  expect(current.handoff).toBeUndefined();
  active.current = 'new';
  live = true;
  await act(async () => { finishSecond('opened'); });
  await render();
  const request = current.handoff!.draftRequest!;
  expect(request.text).toBe('Second');
  act(() => { current.handoff!.onDraftRequestHandled!({ id: request.id, status: 'applied' }); });
  await expect(second).resolves.toBe(true);
});
