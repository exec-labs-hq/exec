import { act, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { useConsolePromptDestination } from '../useConsolePromptDestination.js';
import { useComposerDraftRequestSlot } from '../../../../../features/conversations/composer/hooks/useComposerDraftRequestSlot.js';
import type { ComposerWorkspaceDraft } from '../../../../../features/conversations/public.js';
import type { BotProjectPicker } from '../../../../../features/tasks/components/BotProjectPicker.js';
import type { TaskOpenOutcome } from '../../../../../features/tasks/public.js';

type PickerProps = ComponentProps<typeof BotProjectPicker>;
const seen = vi.hoisted(() => ({ picker: null as PickerProps | null }));
vi.mock('../../../../../features/tasks/public.js', () => ({
  BotProjectPicker: (props: PickerProps) => { seen.picker = props; return null; },
}));

const attachment = { kind: 'path' as const, id: 'notes', path: '/example/notes.md', name: 'notes.md' };
const pasted = { kind: 'pasted-text' as const, id: 'paste', name: 'Pasted text.txt' as const, text: 'Supporting details' };
let host: HTMLDivElement;
let view: Root;
let current: ReturnType<typeof useConsolePromptDestination>;
let normal: ReturnType<typeof useComposerDraftRequestSlot>;
let draft: ComposerWorkspaceDraft;
let contextDraft: ComposerWorkspaceDraft;
let intent: { current: () => boolean };
let liveIntent: boolean;
let accountId: string;
let live: boolean;
let activeBotId: string | null;
let homeProjectId: string | null;
const activeBot = { current: null as string | null };
const openTask = vi.fn<(id: string) => Promise<TaskOpenOutcome>>();
const confirmLeave = vi.fn<() => Promise<boolean>>();
const prepareProject = vi.fn<(id: string) => void>();
const navigate = vi.fn();
const chooseHomeBot = vi.fn();

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function Probe(): React.ReactNode {
  // Root owners expose many unrelated actions. This fixture supplies exactly the ports this hook reads.
  const ports = {
    root: { currentUser: { id: accountId }, routeState: { isLive: live, isHome: !live },
      workspace: { repositories: [{ id: 'project', name: 'Project' }] },
      taskRuntimeState: { activeTaskConversationId: activeBotId, activeTaskConversationRef: activeBot,
        taskState: { loaded: true, tasks: [], nextCursor: null }, loadMoreTasks: vi.fn() },
      homeDraft: { homeRepositoryId: homeProjectId, homeBotId: null, chooseHomeBot: chooseHomeBot, prepareRepositoryWork: prepareProject } },
    shell: { workspaceLoaded: true, captureExplicitThreadAction: () => intent, confirmLeave, navigateAfterLeaveConfirmed: navigate },
    workspace: { activeRepository: null }, openTask,
  } as unknown as Parameters<typeof useConsolePromptDestination>[0];
  current = useConsolePromptDestination(ports);
  normal = useComposerDraftRequestSlot({ lifetimeKey: accountId, scopedTabId: 'bot-b' });
  return current.workspaceSelector({ open: true, onOpenChange: vi.fn(), compact: false,
    draft: contextDraft, getDraft: () => draft, agent: { harnessId: 'codex', modelId: 'model' } });
}
const render = () => act(async () => view.render(<Probe />));
const picker = () => seen.picker!;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.clearAllMocks();
  openTask.mockReset(); confirmLeave.mockReset().mockResolvedValue(true);
  accountId = 'account'; live = true; activeBotId = 'bot-a'; activeBot.current = 'bot-a'; homeProjectId = null;
  draft = { text: 'Original question', attachments: [attachment] }; contextDraft = draft;
  liveIntent = true; intent = { current: () => liveIntent };
  host = document.createElement('div'); document.body.append(host); view = createRoot(host);
});
afterEach(async () => { await act(async () => view.unmount()); host.remove(); });

test('bot lookup transfers the latest text and both attachment kinds, then clears only its own acknowledgement', async () => {
  const lookup = deferred<TaskOpenOutcome>(); openTask.mockReturnValue(lookup.promise);
  await render();
  act(() => picker().onChooseBot('bot-b'));
  draft = { text: 'Revised while the lookup was pending', attachments: [attachment, pasted] };
  activeBot.current = 'bot-b'; activeBotId = 'bot-b'; live = true;
  await act(async () => { lookup.resolve('opened'); await lookup.promise; });
  await render();
  const request = current.handoff!.draftRequest!;
  expect(request).toMatchObject({ targetTabId: 'bot-b', ...draft, replace: true });
  expect(request.id).toBeLessThan(0);
  act(() => current.handoff!.onDraftRequestHandled!({ id: request.id - 1, status: 'applied' }));
  expect(current.handoff!.draftRequest!.id).toBe(request.id);
  act(() => current.handoff!.onDraftRequestHandled!({ id: request.id, status: 'applied' }));
  expect(current.handoff).toBeUndefined();
});

test('project confirmation reads the latest draft and preserves its attachments before navigating', async () => {
  const confirmation = deferred<boolean>(); confirmLeave.mockReturnValue(confirmation.promise);
  live = true; activeBotId = 'bot-a'; activeBot.current = 'bot-a';
  await render();
  act(() => picker().onChooseProject('project'));
  draft = { text: 'Latest project request', attachments: [pasted] };
  await act(async () => { confirmation.resolve(true); await confirmation.promise; });
  expect(prepareProject).toHaveBeenCalledExactlyOnceWith('project');
  expect(navigate).toHaveBeenCalledExactlyOnceWith('home');
  live = false; homeProjectId = 'project'; await render();
  expect(current.handoff!.draftRequest).toMatchObject({ targetTabId: 'home', ...draft, replace: true });
});

test.each(['declined', 'superseded', 'unavailable'] as const)('a %s bot lookup cannot leave a transferable draft', async outcome => {
  openTask.mockResolvedValue(outcome);
  await render();
  await act(async () => picker().onChooseBot('bot-b'));
  activeBot.current = 'bot-b'; activeBotId = 'bot-b'; live = true; await render();
  expect(current.handoff).toBeUndefined();
});

test('an opened lookup whose bot is no longer active cannot transfer into a later visit', async () => {
  const lookup = deferred<TaskOpenOutcome>(); openTask.mockReturnValue(lookup.promise);
  await render(); act(() => picker().onChooseBot('bot-b'));
  activeBot.current = 'newer-navigation';
  await act(async () => { lookup.resolve('opened'); await lookup.promise; });
  activeBot.current = 'bot-b'; activeBotId = 'bot-b'; live = true; await render();
  expect(current.handoff).toBeUndefined();
});

test('an account switch retires a pending bot handoff even if that lookup later reports opened', async () => {
  const lookup = deferred<TaskOpenOutcome>(); openTask.mockReturnValue(lookup.promise);
  await render(); act(() => picker().onChooseBot('bot-b'));
  accountId = 'other-account'; await render();
  activeBot.current = 'bot-b'; activeBotId = 'bot-b'; live = true;
  await act(async () => { lookup.resolve('opened'); await lookup.promise; }); await render();
  expect(current.handoff).toBeUndefined();
});

test.each(['navigation', 'account', 'declined'] as const)('a %s change during project confirmation cannot move the draft or navigate', async reason => {
  const confirmation = deferred<boolean>(); confirmLeave.mockReturnValue(confirmation.promise);
  await render(); act(() => picker().onChooseProject('project'));
  if (reason === 'navigation') liveIntent = false;
  if (reason === 'account') { accountId = 'other-account'; await render(); }
  await act(async () => { confirmation.resolve(reason !== 'declined'); await confirmation.promise; });
  expect(prepareProject).not.toHaveBeenCalled(); expect(navigate).not.toHaveBeenCalled();
  live = false; homeProjectId = 'project'; await render(); expect(current.handoff).toBeUndefined();
});

test('handoff IDs stay negative and distinct from canonical positive prefill IDs across successive transfers', async () => {
  openTask.mockImplementation(async id => { activeBot.current = id; return 'opened'; });
  await render();
  act(() => { normal.postComposerDraftRequest({ targetTabId: 'bot-b', text: 'Suggestion' }); });
  const positiveId = normal.draftRequest!.id;
  await act(async () => picker().onChooseBot('bot-b'));
  live = true; activeBotId = 'bot-b'; await render();
  const first = current.handoff!.draftRequest!.id;
  expect(positiveId).toBeGreaterThan(0); expect(first).toBeLessThan(0); expect(first).not.toBe(positiveId);
  const acknowledgeFirst = current.handoff!.onDraftRequestHandled!;
  await act(async () => picker().onChooseProject('project'));
  live = false; homeProjectId = 'project'; await render();
  const second = current.handoff!.draftRequest!.id;
  expect(second).toBeLessThan(first);
  act(() => acknowledgeFirst({ id: first, status: 'applied' }));
  expect(current.handoff!.draftRequest!.id).toBe(second);
});
