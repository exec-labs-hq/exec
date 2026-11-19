// The agents and models the floating pill offers, and what picking one does, driven through the container.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { VoiceCallPillContainer } from '../VoiceCallPillContainer.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const native = vi.hoisted(() => ({
  sync: vi.fn(async (_value: unknown) => undefined),
  last: null as { harnessId: string; modelId: string | null } | null,
  saved: vi.fn(async (_id: string): Promise<unknown> => null),
  items: [] as Array<{ harnessId: string; displayName: string; models: Array<{ id: string; displayName: string }> }>,
  action: null as ((action: string) => void) | null,
  choose: null as ((pick: { kind: string; id: string }) => void) | null,
  picked: vi.fn(),
  agentPicked: vi.fn(),
  load: vi.fn(async (_harnessId: string): Promise<unknown[]> => []),
  opened: vi.fn(),
}));
vi.mock('../../../agents/public.js', () => ({
  useReadyHarnesses: () => ({ items: native.items }),
  formatHarnessName: (id: string) => id,
  readLastChatAgent: () => native.last,
}));
vi.mock('../../../../platform/tauri/companion.js', () => ({
  companionSync: native.sync,
  onCompanionAction: async (handler: (action: string) => void) => { native.action = handler; return () => undefined; },
  onCompanionChoose: async (handler: (pick: { kind: string; id: string }) => void) => { native.choose = handler; return () => undefined; },
}));
vi.mock('../../../../platform/tauri/voice-project-agent.js', () => ({ voiceProjectAgentGet: (id: string) => native.saved(id) }));

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(async () => {
  vi.clearAllMocks();
  // The chosen effort is shared process-wide, so every test starts from the model's own default.
  (await import('../../../conversations/composer/runtime/useModelEffort.js')).setModelEffort('sonnet', 'medium');
  native.items = [];
  native.last = null;
  native.saved.mockImplementation(async () => null);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  host.remove();
  vi.restoreAllMocks();
});

const projects = [
  { repositoryId: 'r', repositoryName: 'vox', threadId: 't1' },
  { repositoryId: 'z', repositoryName: 'api', threadId: null },
];

async function show(sessionState: 'listening' | 'idle', extra: { tasks?: { openTask: { harnessId: string; modelId: string | null } | null; home: { harnessId: string; modelId: string | null } | null }; pick?: { harnessId: string; modelId: string | null }; destination?: { kind: 'project'; repositoryId: string; repositoryName: string } } = {}): Promise<void> {
  await act(async () => {
    root.render(<VoiceCallPillContainer
      sessionState={sessionState} muted={false} destination={extra.destination ?? { kind: 'tasks' }} projects={projects}
      onChooseDestination={native.picked} onChooseAgent={native.agentPicked} loadModels={native.load as never} onOpenConsole={native.opened}
      open={null} openChatAgent={null} agentPick={extra.pick ?? null} tasksAgent={extra.tasks ?? { openTask: null, home: null }} lesson={null}
      onStopLesson={() => undefined} onMuteChange={() => undefined} onEnd={() => undefined}
    />);
  });
}

const codex = { harnessId: 'codex', displayName: 'Codex', capabilities: { modelSelection: 'new_session' }, models: [{ id: 'gpt-5', displayName: 'GPT-5' }, { id: 'o3', displayName: 'o3' }] };
const agentOf = (): unknown => (native.sync.mock.lastCall?.[0] as { agent?: unknown }).agent;

const sonnet = { id: 'sonnet', displayName: 'Sonnet', isDefault: true, efforts: [{ id: 'low' }, { id: 'medium' }, { id: 'high' }], defaultEffort: 'medium' };
const claude = { harnessId: 'claude-code', displayName: 'Claude Code', capabilities: { modelSelection: 'new_session' }, models: [sonnet, { id: 'opus', displayName: 'Opus', isDefault: false }] };
const lastState = (): Record<string, unknown> => native.sync.mock.lastCall?.[0] as Record<string, unknown>;

test('every ready agent and the current agent\'s models are offered, with the current of each and its effort, so the pill can change them', async () => {
  window.localStorage.clear();
  native.items = [claude, codex];
  await show('listening', { tasks: { openTask: null, home: { harnessId: 'claude-code', modelId: null } } });
  const sent = lastState();
  expect(sent.agents).toEqual([{ id: 'claude-code', name: 'Claude Code' }, { id: 'codex', name: 'Codex' }]);
  const models = sent.models as Array<{ id: string; name: string; isDefault?: boolean; efforts?: Array<{ id: string; name: string }> }>;
  expect(models.map((model) => model.id)).toEqual(['sonnet', 'opus']);
  expect(models[0]).toMatchObject({ name: 'Sonnet', isDefault: true });
  expect(models[0]?.efforts?.map((rung) => rung.name)).toEqual(['Low', 'Medium', 'High']);
  expect(sent.model).toBe('sonnet');
  expect(sent.effort).toBe('medium');
});

test('the tooltip names the model from its catalog, not from an inventory list that is usually empty', async () => {
  native.items = [{ ...claude, harnessId: 'tip-agent', displayName: 'Tip', models: [] }];
  const { rememberHarnessModels } = await import('../../../conversations/harness-catalog-public.js');
  rememberHarnessModels('tip-agent', [sonnet] as never);
  await show('listening', { tasks: { openTask: null, home: { harnessId: 'tip-agent', modelId: 'sonnet' } } });
  expect(agentOf()).toEqual({ harnessId: 'tip-agent', harnessName: 'Tip', modelId: 'sonnet', modelName: 'Sonnet' });
});

test('picking an agent chooses it with no model named, and an agent that was never offered does nothing', async () => {
  native.items = [claude, codex];
  await show('listening', { tasks: { openTask: null, home: { harnessId: 'claude-code', modelId: 'opus' } } });
  await act(async () => native.choose?.({ kind: 'agent', id: 'codex' }));
  await act(async () => native.choose?.({ kind: 'agent', id: 'gone' }));
  await act(async () => native.choose?.({ kind: 'agent', id: 'tasks' }));
  expect(native.agentPicked.mock.calls).toEqual([[{ harnessId: 'codex', modelId: null }]]);
});

test('picking a model chooses it for the current agent, and a model that was never offered for that agent does nothing', async () => {
  native.items = [claude, codex];
  await show('listening', { tasks: { openTask: null, home: { harnessId: 'claude-code', modelId: null } } });
  await act(async () => native.choose?.({ kind: 'model', id: 'opus' }));
  await act(async () => native.choose?.({ kind: 'model', id: 'o3' }));
  await act(async () => native.choose?.({ kind: 'model', id: 'tasks' }));
  expect(native.agentPicked.mock.calls).toEqual([[{ harnessId: 'claude-code', modelId: 'opus' }]]);
});

test('an agent whose inventory lists no models has its catalog read, and until it arrives only the agents are offered', async () => {
  window.localStorage.clear();
  const bare = { ...claude, harnessId: 'catalog-agent', displayName: 'Cat', models: [] };
  native.items = [bare, codex];
  let arrive: (models: unknown[]) => void = () => undefined;
  native.load.mockImplementation(() => new Promise((resolve) => { arrive = resolve; }));
  await show('listening', { tasks: { openTask: null, home: { harnessId: 'catalog-agent', modelId: null } } });
  expect(native.load).toHaveBeenCalledWith('catalog-agent');
  expect(lastState().agents).toHaveLength(2);
  expect('models' in lastState()).toBe(false);
  await act(async () => { arrive([sonnet]); });
  expect((lastState().models as Array<{ id: string }>).map((model) => model.id)).toEqual(['sonnet']);
  expect(lastState().effort).toBe('medium');
});

test('only the current agent\'s catalog is read, and not while no call is live', async () => {
  const bare = (id: string) => ({ ...claude, harnessId: id, displayName: id, models: [] });
  native.items = [bare('read-a'), bare('read-b')];
  await show('idle', { tasks: { openTask: null, home: { harnessId: 'read-a', modelId: null } } });
  expect(native.load).not.toHaveBeenCalled();
  await show('listening', { tasks: { openTask: null, home: { harnessId: 'read-a', modelId: null } } });
  expect(native.load.mock.calls).toEqual([['read-a']]);
});

test('one ready agent with no models to choose from offers nothing to pick', async () => {
  native.items = [{ ...claude, capabilities: { modelSelection: 'none' } }] as never;
  await show('listening', { tasks: { openTask: null, home: { harnessId: 'claude-code', modelId: null } } });
  expect('agents' in lastState() || 'models' in lastState()).toBe(false);
});

test('picking an effort sets it for the current model, the same one the Composer uses, and one it does not offer is ignored', async () => {
  window.localStorage.clear();
  native.items = [claude];
  await show('listening', { tasks: { openTask: null, home: { harnessId: 'claude-code', modelId: 'sonnet' } } });
  const { currentModelEffort } = await import('../../../conversations/model-effort-public.js');
  expect(currentModelEffort(sonnet)).toBe('medium');
  await act(async () => { native.choose?.({ kind: 'effort', id: 'high' }); });
  expect(currentModelEffort(sonnet)).toBe('high');
  expect(lastState().effort).toBe('high');
  await act(async () => { native.choose?.({ kind: 'effort', id: 'ultra' }); });
  expect(currentModelEffort(sonnet)).toBe('high');
});

test('a model with no effort ladder shows no effort, and a rung picked for it is ignored', async () => {
  native.items = [claude];
  await show('listening', { tasks: { openTask: null, home: { harnessId: 'claude-code', modelId: 'opus' } } });
  expect(lastState().model).toBe('opus');
  expect('effort' in lastState()).toBe(false);
  native.choose?.({ kind: 'effort', id: 'high' });
  const { currentModelEffort } = await import('../../../conversations/model-effort-public.js');
  expect(currentModelEffort({ id: 'opus', displayName: 'Opus', isDefault: false })).toBeNull();
});

test('an open Task still offers every ready agent and model for the next spoken request', async () => {
  window.localStorage.clear();
  native.items = [claude, codex];
  await show('listening', { tasks: { openTask: { harnessId: 'claude-code', modelId: 'sonnet' }, home: null } });
  const sent = lastState();
  expect(sent.agents).toEqual([{ id: 'claude-code', name: 'Claude Code' }, { id: 'codex', name: 'Codex' }]);
  expect((sent.models as Array<{ id: string }>).map((model) => model.id)).toEqual(['sonnet', 'opus']);
  expect(sent.model).toBe('sonnet');
  expect(sent.effort).toBe('medium');
  await act(async () => native.choose?.({ kind: 'model', id: 'opus' }));
  await act(async () => native.choose?.({ kind: 'agent', id: 'codex' }));
  expect(native.agentPicked.mock.calls).toEqual([[{ harnessId: 'claude-code', modelId: 'opus' }], [{ harnessId: 'codex', modelId: null }]]);
  const { currentModelEffort } = await import('../../../conversations/model-effort-public.js');
  await act(async () => { native.choose?.({ kind: 'effort', id: 'high' }); });
  expect(currentModelEffort(sonnet)).toBe('high');
  expect(lastState().effort).toBe('high');
});

test('opening and closing a Task over and over never loses the effort control, and it always matches the state', async () => {
  window.localStorage.clear();
  native.items = [claude, codex];
  const home = { harnessId: 'claude-code', modelId: 'sonnet' };
  for (let turn = 0; turn < 25; turn += 1) {
    const task = turn % 2 === 0 ? { harnessId: 'claude-code', modelId: 'sonnet' } : null;
    await show('listening', { tasks: { openTask: task, home } });
    const sent = lastState();
    expect(sent.effort).toBe('medium');
    expect('agents' in sent).toBe(true);
    expect((sent.models as unknown[]).length).toBe(2);
  }
});

test('a New bot model with no effort ladder still offers other agents and models', async () => {
  native.items = [claude, codex];
  await show('listening', { tasks: { openTask: null, home: { harnessId: 'claude-code', modelId: 'opus' } } });
  expect(lastState().agents).toHaveLength(2);
  expect(lastState().models).toHaveLength(2);
  expect('effort' in lastState()).toBe(false);
});

test('an explicit Tasks pick is shown ahead of the open Task without losing its selected model effort', async () => {
  native.items = [claude, codex];
  await show('listening', { pick: { harnessId: 'claude-code', modelId: 'sonnet' }, tasks: { openTask: { harnessId: 'codex', modelId: 'gpt-5' }, home: null } });
  expect(lastState().agent).toMatchObject({ harnessId: 'claude-code', modelId: 'sonnet' });
  expect(lastState().effort).toBe('medium');
});

test('reselecting the current agent keeps the displayed model and effort', async () => {
  const deep = { ...sonnet, id: 'deep', displayName: 'Deep', isDefault: false, defaultEffort: 'high' };
  native.items = [{ ...claude, models: [sonnet, deep] }, codex];
  await show('listening', { tasks: { openTask: null, home: { harnessId: 'claude-code', modelId: 'deep' } } });
  await act(async () => native.choose?.({ kind: 'agent', id: 'claude-code' }));
  expect(native.agentPicked).not.toHaveBeenCalled();
  expect(lastState().agent).toMatchObject({ harnessId: 'claude-code', modelId: 'deep' });
  expect(lastState().model).toBe('deep');
  expect(lastState().effort).toBe('high');
});

test('reselecting the displayed default model is a no-op for a Task with an implicit model', async () => {
  native.items = [claude, codex];
  await show('listening', { tasks: { openTask: { harnessId: 'claude-code', modelId: null }, home: null } });
  expect(lastState().model).toBe('sonnet');
  await act(async () => native.choose?.({ kind: 'model', id: 'sonnet' }));
  expect(native.agentPicked).not.toHaveBeenCalled();
});

test('no model is offered when no agent is ready', async () => {
  native.items = [];
  await show('listening');
  expect('models' in lastState()).toBe(false);
});

test('switching to an agent whose catalog is still being read changes the pill once, with its models, not through a pill with no model button', async () => {
  window.localStorage.clear();
  const bare = { ...claude, harnessId: 'switch-agent', displayName: 'Switch', models: [] };
  native.items = [claude, bare];
  let arrive: (models: unknown[]) => void = () => undefined;
  native.load.mockImplementation(() => new Promise((resolve) => { arrive = resolve; }));
  await show('listening', { tasks: { openTask: null, home: { harnessId: 'claude-code', modelId: 'sonnet' } } });
  expect(lastState().models).toBeDefined();
  native.sync.mockClear();

  await show('listening', { pick: { harnessId: 'switch-agent', modelId: null }, tasks: { openTask: null, home: { harnessId: 'claude-code', modelId: 'sonnet' } } });
  expect(native.sync.mock.calls.filter(([state]) => !('models' in (state as object)))).toEqual([]);

  await act(async () => { arrive([sonnet]); });
  expect(native.sync).toHaveBeenCalledTimes(1);
  expect(lastState()).toMatchObject({ agent: { harnessId: 'switch-agent' }, model: 'sonnet' });
});
