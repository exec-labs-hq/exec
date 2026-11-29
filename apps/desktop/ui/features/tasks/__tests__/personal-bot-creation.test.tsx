import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, test, vi } from 'vitest';
import type { PersonalBotIdentityResult } from '../../../platform/tauri/harness/personal-identity.js';
import { usePersonalBotCreation, type BotCreationAgent } from '../runtime/usePersonalBotCreation.js';
import { currentModelEffort, setModelEffort } from '../../conversations/model-effort-public.js';

const create = vi.hoisted(() => vi.fn());
vi.mock('../../../platform/tauri/harness/personal-identity.js', () => ({ harnessPersonalBotCreate: create }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); vi.resetAllMocks(); });
const result: PersonalBotIdentityResult = { ok: true, identity: {
  conversationId: 'created-bot', scopeId: 'bot-scope', title: 'Research', description: 'Check reliable sources.',
  harnessId: 'codex', modelId: 'model', appearance: { preset: 'teal', isDefault: false },
} };

function mount(agent: BotCreationAgent | null = { harnessId: 'codex', modelId: 'model' }) {
  const onCreated = vi.fn();
  const root = createRoot(document.createElement('div'));
  const ref: { current: ReturnType<typeof usePersonalBotCreation> | null } = { current: null };
  const props = { accountId: 'account-a', agent, onCreated };
  function Probe(input: typeof props) { ref.current = usePersonalBotCreation(input); return null; }
  const render = (input = props) => act(async () => root.render(<Probe {...input} />));
  cleanups.push(async () => { await act(async () => root.unmount()); });
  const draft = async (description = 'Check reliable sources.') => act(async () => {
    ref.current!.setDraft({ title: 'Research', description, appearance: 'teal' });
  });
  return { props, render, ref, onCreated, draft };
}

test('setup saves explicit metadata on the selected engine without sending a greeting request', async () => {
  create.mockResolvedValue(result);
  const view = mount(); await view.render();
  await act(async () => view.ref.current!.open('voice', { agent: { harnessId: 'claude-code', modelId: 'chosen' } }));
  await view.draft();
  await view.render({ ...view.props, agent: { harnessId: 'changed-home-agent', modelId: 'other' } });
  await act(async () => view.ref.current!.create());
  expect(create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    harness_id: 'claude-code', model_id: 'chosen',
    title: 'Research', description: 'Check reliable sources.', appearance: 'teal',
  }));
  expect(view.onCreated).toHaveBeenCalledExactlyOnceWith(result.ok ? result.identity : null, 'voice');
  expect(view.ref.current!.draft).toBeNull();
});

test('the selected effort is applied only after confirmed creation for the same engine', async () => {
  const model = { id: 'model', displayName: 'Model', isDefault: true, efforts: [{ id: 'low' }, { id: 'high' }] };
  setModelEffort(model.id, 'low');
  create.mockResolvedValueOnce({ ok: false, code: 'failed' }).mockResolvedValueOnce(result);
  const view = mount(); await view.render();
  await act(async () => view.ref.current!.open()); await view.draft();
  const preference = { modelId: model.id, effort: 'high' };
  await act(async () => view.ref.current!.create(preference));
  expect(currentModelEffort(model)).toBe('low');
  await act(async () => view.ref.current!.create(preference));
  expect(currentModelEffort(model)).toBe('high');
});

test('a double Save shares one in-flight creation and keeps the form busy', async () => {
  let finish!: (value: PersonalBotIdentityResult) => void;
  create.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  const view = mount(); await view.render();
  await act(async () => view.ref.current!.open()); await view.draft();
  let first!: Promise<boolean>;
  await act(async () => { first = view.ref.current!.create(); void view.ref.current!.create(); });
  expect(create).toHaveBeenCalledTimes(1); expect(view.ref.current!.saving).toBe(true);
  await act(async () => { finish(result); await first; });
  expect(view.onCreated).toHaveBeenCalledTimes(1);
});

test('create reports whether the bot was saved, so a caller can wait for it', async () => {
  create.mockResolvedValueOnce({ ok: false, code: 'unavailable' } as unknown as PersonalBotIdentityResult).mockResolvedValueOnce(result);
  const view = mount(); await view.render();
  await act(async () => view.ref.current!.open('sidebar')); await view.draft();
  let outcomes: boolean[] = [];
  await act(async () => { outcomes = [await view.ref.current!.create()]; });
  expect(outcomes).toEqual([false]);
  expect(view.onCreated).not.toHaveBeenCalled();
  await act(async () => { outcomes = [await view.ref.current!.create()]; });
  expect(outcomes).toEqual([true]);
  expect(view.onCreated).toHaveBeenCalledTimes(1);
});

test('the creation form can override both the default agent and model before saving', async () => {
  create.mockResolvedValue(result);
  const view = mount(); await view.render();
  await act(async () => view.ref.current!.open('composer'));
  expect(view.ref.current!.agent).toEqual(view.props.agent);
  await view.draft();
  await act(async () => view.ref.current!.setAgent({ harnessId: 'claude-code', modelId: 'preferred-model' }));
  expect(view.ref.current!.agent).toEqual({ harnessId: 'claude-code', modelId: 'preferred-model' });
  await act(async () => view.ref.current!.create());
  expect(create).toHaveBeenCalledWith(expect.objectContaining({ harness_id: 'claude-code', model_id: 'preferred-model' }));
});

test('an uncertain creation retries the same ID; changed setup receives a new ID', async () => {
  create.mockRejectedValue(new Error('timeout'));
  const view = mount(); await view.render();
  await act(async () => view.ref.current!.open()); await view.draft();
  await act(async () => view.ref.current!.create());
  const firstId = create.mock.calls[0]![0].conversation_id;
  expect(view.ref.current!.draft?.description).toBe('Check reliable sources.');
  expect(view.ref.current!.error).toContain('same request');
  await act(async () => view.ref.current!.create());
  expect(create.mock.calls[1]![0].conversation_id).toBe(firstId);
  await view.draft('Review accessibility.'); await act(async () => view.ref.current!.create());
  expect(create.mock.calls[2]![0].conversation_id).not.toBe(firstId);
});

test('setup retries the same bot after a lost reply even if the suggested agent changes', async () => {
  const created = new Set<string>();
  create.mockImplementation(async ({ conversation_id }: { conversation_id: string }) => {
    if (created.has(conversation_id)) return result;
    created.add(conversation_id);
    throw new Error('The bot was saved and its reply was lost');
  });
  const view = mount(null);
  await view.render();
  await act(async () => view.ref.current!.open('voice'));
  await view.draft();
  await view.render({ ...view.props, agent: { harnessId: 'codex', modelId: 'model' } });
  await act(async () => view.ref.current!.create());
  expect(view.ref.current!.error).toContain('same request');
  await view.render({ ...view.props, agent: { harnessId: 'claude-code', modelId: 'other' } });
  await act(async () => view.ref.current!.create());
  expect(create.mock.calls[1]?.[0]).toEqual(create.mock.calls[0]?.[0]);
  expect(created.size).toBe(1);
  expect(view.onCreated).toHaveBeenCalledExactlyOnceWith(result.ok ? result.identity : null, 'voice');
});

test('a late result or a retained Save callback cannot open a bot in another account', async () => {
  let finish!: (value: PersonalBotIdentityResult) => void;
  create.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  const view = mount(); await view.render();
  await act(async () => view.ref.current!.open()); await view.draft();
  const staleSave = view.ref.current!.create;
  let first!: Promise<boolean>;
  await act(async () => { first = staleSave(); });
  await view.render({ ...view.props, accountId: 'account-b' });
  await act(async () => { finish(result); await first; await staleSave(); });
  expect(view.onCreated).not.toHaveBeenCalled(); expect(create).toHaveBeenCalledTimes(1);
  expect(view.ref.current!.draft).toBeNull(); expect(view.ref.current!.saving).toBe(false);
});

test('invalid setup remains local and calls no native operation', async () => {
  const view = mount(); await view.render();
  await act(async () => view.ref.current!.open());
  await act(async () => view.ref.current!.create());
  await act(async () => view.ref.current!.setDraft({ title: 'Research', description: '\u0000', appearance: 'teal' }));
  await act(async () => view.ref.current!.create());
  expect(create).not.toHaveBeenCalled();
});
