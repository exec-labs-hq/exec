// What a spoken request carries and what the pill can change: the effort for the model that does the
// work, and the agent and model picked on the pill.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { useConsoleVoiceDestination } from '../useConsoleVoiceDestination.js';

const mocks = vi.hoisted(() => ({
  options: null as null | { tasks: { submit: (...a: unknown[]) => Promise<void> }; project: { submit: (...a: unknown[]) => Promise<void> } | null; other: { submit: (...a: unknown[]) => Promise<void> } | null },
  destination: { kind: 'tasks' } as { kind: string; repositoryId?: string },
  chooseAgent: vi.fn(),
  agentPick: null as null | { harnessId: string; modelId: string | null },
  items: [] as unknown[],
  models: vi.fn(async (..._args: unknown[]) => ({ models: [] as unknown[] })),
  repoModels: vi.fn(async (..._args: unknown[]) => ({ models: [] as unknown[] })),
}));
vi.mock('../../../../../platform/tauri/harness/catalog.js', () => ({ getHarnessModels: mocks.models, getRepositoryHarnessModels: mocks.repoModels }));
vi.mock('../../../../../features/agents/public.js', () => ({ useReadyHarnesses: () => ({ items: mocks.items }) }));
vi.mock('../../../../../features/voice/public.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../../../../features/voice/public.js')>(),
  projectOptions: () => [{ repositoryId: 'r1', repositoryName: 'vox', threadId: 't' }],
  useVoiceAdmission: (options: typeof mocks.options) => { mocks.options = options; return vi.fn(); },
  useVoiceDestination: () => ({ destination: mocks.destination, agentPick: mocks.agentPick, chooseAgent: mocks.chooseAgent }),
  withBrief: (text: string) => text,
}));
vi.mock('../../../../../platform/tauri/voice-project-agent.js', () => ({ voiceProjectAgentGet: vi.fn() }));

const sonnet = { id: 'sonnet', displayName: 'Sonnet', isDefault: true, efforts: [{ id: 'low' }, { id: 'medium' }, { id: 'high' }], defaultEffort: 'medium' };
const plain = { id: 'plain', displayName: 'Plain', isDefault: false };
const claude = { harnessId: 'claude-code', displayName: 'Claude Code', models: [sonnet, plain] };

const home = { setHomeAgent: vi.fn() };
const submits = { project: vi.fn(async (..._args: unknown[]) => undefined), task: vi.fn(async (..._args: unknown[]) => undefined) };
let root: Root;
let pick!: (agent: { harnessId: string; modelId: string | null }) => void;
let loadModels!: (harnessId: string) => Promise<unknown>;

function Harness({ taskId, scope = 's', repo = 'r1', taskModel = 'sonnet' }: { taskId: string | null; scope?: string | null; repo?: string | null; taskModel?: string | null }) {
  const voice = useConsoleVoiceDestination({
    conversation: { voiceOwnerWindowKey: null, voiceOwnerTab: { kind: 'chat', sessionId: 'c1', harnessId: 'claude-code', selectedModelId: 'sonnet' }, activeTaskSnapshot: taskId ? { readOnly: false, binding: { harnessId: 'claude-code', selectedModelId: taskModel } } : undefined },
    project: { ensure: vi.fn(), startInThread: vi.fn(), submit: submits.project },
    root: {
      currentUser: { id: 'a' }, workspace: { repositories: [{ id: 'r1', name: 'vox' }], threads: [] }, routeState: { isLive: true },
      taskRuntimeState: { activeTaskConversationId: taskId, taskState: { scopeId: scope } }, homeDraft: { homeAgent: {}, setHomeAgent: home.setHomeAgent },
    },
    tasks: { ensure: vi.fn(), submit: submits.task },
    workspace: { activeThread: { id: 't' }, activeRepository: repo ? { id: repo, name: 'vox' } : null },
  } as never);
  pick = voice.pickAgent;
  loadModels = voice.loadModels;
  return null;
}
const show = async (taskId: string | null = null, scope: string | null = 's', repo: string | null = 'r1', taskModel: string | null = 'sonnet'): Promise<void> => { await act(async () => root.render(<Harness taskId={taskId} scope={scope} repo={repo} taskModel={taskModel} />)); };
const ready = (modelId: string | null) => ({ binding: { sessionId: 'c1', harnessId: 'claude-code', modelId } });

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  // The chosen effort is shared process-wide, so every test starts from the model's own default.
  const { setModelEffort } = await import('../../../../../features/conversations/composer/runtime/useModelEffort.js');
  setModelEffort('sonnet', 'medium');
  mocks.items = [claude];
  mocks.destination = { kind: 'tasks' };
  mocks.agentPick = null;
  root = createRoot(document.createElement('div'));
});
afterEach(async () => { await act(async () => root.unmount()); });

test('a spoken request to a Task carries the effort the Composer would send for that model', async () => {
  await show();
  await mocks.options?.tasks.submit('hi', [], 'hi', ready('sonnet'));
  expect(submits.task).toHaveBeenLastCalledWith('hi', [], 'hi', ready('sonnet'), 'medium');
  const { setModelEffort } = await import('../../../../../features/conversations/composer/runtime/useModelEffort.js');
  setModelEffort('sonnet', 'high');
  await mocks.options?.tasks.submit('hi', [], 'hi', ready('sonnet'));
  expect(submits.task).toHaveBeenLastCalledWith('hi', [], 'hi', ready('sonnet'), 'high');
});

test('a spoken request to a project chat, or to another project, carries it too', async () => {
  await show();
  await mocks.options?.project?.submit('hi', [], 'hi', ready('sonnet'));
  await mocks.options?.other?.submit('hi', [], 'hi', ready('sonnet'));
  expect(submits.project.mock.calls.map((call) => call[4])).toEqual(['medium', 'medium']);
});

test('with no model named the agent\'s default model supplies the effort, and a model with no ladder sends none', async () => {
  await show();
  await mocks.options?.tasks.submit('hi', [], 'hi', ready(null));
  expect(submits.task).toHaveBeenLastCalledWith('hi', [], 'hi', ready(null), 'medium');
  await mocks.options?.tasks.submit('hi', [], 'hi', ready('plain'));
  expect(submits.task).toHaveBeenLastCalledWith('hi', [], 'hi', ready('plain'), null);
});

test('an agent that is not in the inventory any more sends no effort instead of guessing', async () => {
  mocks.items = [];
  await show();
  await mocks.options?.tasks.submit('hi', [], 'hi', ready('sonnet'));
  expect(submits.task).toHaveBeenLastCalledWith('hi', [], 'hi', ready('sonnet'), null);
});

test('in a project the agent picked on the pill is remembered for that project', async () => {
  mocks.destination = { kind: 'project', repositoryId: 'r1' };
  await show();
  pick({ harnessId: 'codex', modelId: 'gpt-5' });
  expect(mocks.chooseAgent).toHaveBeenCalledWith({ harnessId: 'codex', modelId: 'gpt-5' }, 'r1');
  expect(home.setHomeAgent).not.toHaveBeenCalled();
});

test('in Tasks the agent picked on the pill is the agent Home would use for the next new Task', async () => {
  await show();
  pick({ harnessId: 'codex', modelId: null });
  expect(home.setHomeAgent).toHaveBeenCalledWith({ harnessId: 'codex', modelId: null });
  expect(mocks.chooseAgent).toHaveBeenCalledWith({ harnessId: 'codex', modelId: null }, 'tasks');
});

test('an explicit agent pick while a Task is open is saved for the next spoken request', async () => {
  await show('task-9');
  pick({ harnessId: 'codex', modelId: 'gpt-5' });
  expect(home.setHomeAgent).toHaveBeenCalledWith({ harnessId: 'codex', modelId: 'gpt-5' });
  expect(mocks.chooseAgent).toHaveBeenCalledWith({ harnessId: 'codex', modelId: 'gpt-5' }, 'tasks');
});

test('the effort comes from the catalog the Composer remembered, because the inventory\'s own model list is usually empty', async () => {
  const { rememberHarnessModels } = await import('../../../../../features/conversations/composer/runtime/harness-model-cache.js');
  rememberHarnessModels('remembered-agent', [sonnet]);
  mocks.items = [{ harnessId: 'remembered-agent', displayName: 'R', models: [] }];
  await show();
  const bound = { binding: { sessionId: 'c1', harnessId: 'remembered-agent', modelId: 'sonnet' } };
  await mocks.options?.tasks.submit('hi', [], 'hi', bound);
  expect(submits.task).toHaveBeenLastCalledWith('hi', [], 'hi', bound, 'medium');
});

test('a bound Task sends its chosen effort from its known catalog during an inventory refresh', async () => {
  const { rememberHarnessModels } = await import('../../../../../features/conversations/harness-catalog-public.js');
  const { setModelEffort } = await import('../../../../../features/conversations/model-effort-public.js');
  rememberHarnessModels('refreshing-agent', [sonnet]);
  setModelEffort('sonnet', 'high');
  mocks.items = [];
  await show('task-9');
  const bound = { binding: { sessionId: 'task-9', harnessId: 'refreshing-agent', modelId: 'sonnet' } };
  await mocks.options?.tasks.submit('hi', [], 'hi', bound);
  expect(submits.task).toHaveBeenLastCalledWith('hi', [], 'hi', bound, 'high');
});

test('a catalog supplied by inventory also keeps the chosen effort while that inventory refreshes', async () => {
  await show('task-9');
  const { setModelEffort } = await import('../../../../../features/conversations/model-effort-public.js');
  setModelEffort('sonnet', 'high');
  mocks.items = [];
  await show('task-9');
  await mocks.options?.tasks.submit('hi', [], 'hi', ready('sonnet'));
  expect(submits.task).toHaveBeenLastCalledWith('hi', [], 'hi', ready('sonnet'), 'high');
});

test('without a declared default, a null model binding uses the first catalog model just like the pill', async () => {
  mocks.items = [{ ...claude, models: [{ ...sonnet, isDefault: false }, plain] }];
  await show();
  await mocks.options?.tasks.submit('hi', [], 'hi', ready(null));
  expect(submits.task).toHaveBeenLastCalledWith('hi', [], 'hi', ready(null), 'medium');
});

test('New bot keeps its explicit model selection independent of a browsed bot default', async () => {
  await show('task-9', 's', 'r1', null);
  pick({ harnessId: 'claude-code', modelId: 'sonnet' });
  expect(mocks.chooseAgent).toHaveBeenCalledWith({ harnessId: 'claude-code', modelId: 'sonnet' }, 'tasks');
});

test('choosing another New bot model replaces its pending model without using a browsed bot binding', async () => {
  mocks.agentPick = { harnessId: 'claude-code', modelId: 'plain' };
  await show('task-9', 's', 'r1', null);
  pick({ harnessId: 'claude-code', modelId: 'sonnet' });
  expect(mocks.chooseAgent).toHaveBeenCalledWith({ harnessId: 'claude-code', modelId: 'sonnet' }, 'tasks');
});

test('models are read in the Tasks scope the way the Composer reads them, else in the open project, else not at all', async () => {
  mocks.models.mockResolvedValueOnce({ models: [sonnet] });
  await show(null, 'scope-1', 'r1');
  await expect(loadModels('claude-code')).resolves.toEqual([sonnet]);
  expect(mocks.models).toHaveBeenCalledWith('scope-1', 'claude-code');
  mocks.repoModels.mockResolvedValueOnce({ models: [plain] });
  await show(null, null, 'r1');
  await expect(loadModels('claude-code')).resolves.toEqual([plain]);
  expect(mocks.repoModels).toHaveBeenCalledWith('r1', 'claude-code');
  await show(null, null, null);
  await expect(loadModels('claude-code')).rejects.toThrow();
});

test('a spoken request loads an uncached agent catalog on demand so chosen effort is never dropped', async () => {
  const { setModelEffort } = await import('../../../../../features/conversations/model-effort-public.js');
  const lazyOpus = { id: 'lazy-opus', displayName: 'Opus', isDefault: true, efforts: [{ id: 'low' }, { id: 'high' }], defaultEffort: 'low' };
  setModelEffort('lazy-opus', 'high');
  mocks.items = [{ harnessId: 'lazy-agent', displayName: 'Lazy Agent', models: [], capabilities: { modelSelection: 'dynamic' } }];
  mocks.models.mockResolvedValueOnce({ models: [lazyOpus] });
  await show(null, 'scope-1', 'r1');
  const bound = { binding: { sessionId: 'c-lazy', harnessId: 'lazy-agent', modelId: 'lazy-opus' } };
  await mocks.options?.tasks.submit('analyze architecture', [], 'analyze architecture', bound);
  expect(mocks.models).toHaveBeenCalledWith('scope-1', 'lazy-agent');
  expect(submits.task).toHaveBeenLastCalledWith('analyze architecture', [], 'analyze architecture', bound, 'high');
});
