import { beforeEach, expect, test, vi } from 'vitest';
import { admitVoiceRequest, type AdmissionContext } from '../voice-admission.js';
import { BOT_ENGINE_FIXED, BOT_UNAVAILABLE } from '../personal-voice-admission.js';

interface Ready { binding: { sessionId: string } }
const get = vi.fn();
const ensure = vi.fn();
const submit = vi.fn();
const promoted = vi.fn();
const context = (): AdmissionContext<Ready> => ({
  destination: { kind: 'tasks', conversationId: 'selected-bot' },
  ready: [{ harnessId: 'pi', name: 'Pi', models: ['model'] }], last: null,
  tasks: {
    scopeId: 'home-scope', homeAgent: { harnessId: 'another-agent', modelId: null },
    openTask: { conversationId: 'browsed-bot', agent: { harnessId: 'another-agent', modelId: null } },
    pick: null, ensure: vi.fn(), ensurePersonal: ensure, resolvePersonal: get, submit,
    creationRequestId: 'selection-uuid', onAdmitted: promoted,
  },
  project: null, other: null,
});
beforeEach(() => {
  vi.resetAllMocks();
  get.mockResolvedValue({ conversationId: 'selected-bot', scopeId: 'owned-scope', agent: { harnessId: 'pi', modelId: 'model' } });
  ensure.mockResolvedValue({ binding: { sessionId: 'selected-bot' } });
  submit.mockResolvedValue(undefined);
});

test('selected offscreen bot resolves native ownership and resumes exactly its bound agent', async () => {
  const value = context();
  const admission = await admitVoiceRequest(value, 'Follow up', id => id);
  expect(get).toHaveBeenCalledWith('selected-bot');
  expect(ensure).toHaveBeenCalledWith('owned-scope', {
    conversationId: 'selected-bot', harnessId: 'pi', modelId: 'model',
  }, 'selection-uuid', expect.any(String));
  expect(value.tasks.ensure).not.toHaveBeenCalled();
  expect(promoted).not.toHaveBeenCalled();
  await admission.submit(); expect(submit).toHaveBeenCalledOnce();
  expect(promoted).toHaveBeenCalledWith('selected-bot');
});

test('an unavailable explicit bot never falls back to a new or browsed conversation', async () => {
  get.mockRejectedValue(new Error('Unavailable'));
  await expect(admitVoiceRequest(context(), 'Follow up', id => id)).rejects.toThrow(BOT_UNAVAILABLE);
  expect(ensure).not.toHaveBeenCalled(); expect(submit).not.toHaveBeenCalled();
});

test('a mismatched engine pick refuses instead of silently creating a new bot', async () => {
  const value = context(); value.tasks.pick = { harnessId: 'other', modelId: null };
  await expect(admitVoiceRequest(value, 'Follow up', id => id)).rejects.toThrow(BOT_ENGINE_FIXED);
  expect(ensure).not.toHaveBeenCalled();
});

test('a model that disappeared is refused rather than replaced with the agent default', async () => {
  const value = context(); value.ready = [{ harnessId: 'pi', name: 'Pi', models: ['different-model'] }];
  await expect(admitVoiceRequest(value, 'Follow up', id => id)).rejects.toThrow('model is unavailable');
  expect(ensure).not.toHaveBeenCalled();
});

test('an incorrect prepared owner is never sent or promoted', async () => {
  ensure.mockResolvedValue({ binding: { sessionId: 'wrong-bot' } });
  await expect(admitVoiceRequest(context(), 'Follow up', id => id)).rejects.toThrow(BOT_UNAVAILABLE);
  expect(submit).not.toHaveBeenCalled(); expect(promoted).not.toHaveBeenCalled();
});

test('account retirement while native lookup waits prevents preparation and delivery', async () => {
  let active = true; let resolve!: (value: unknown) => void;
  get.mockReturnValue(new Promise(done => { resolve = done; }));
  const value = context(); value.isCurrent = () => active;
  const work = admitVoiceRequest(value, 'Follow up', id => id);
  active = false; resolve({ conversationId: 'selected-bot', scopeId: 'owned-scope', agent: { harnessId: 'pi', modelId: 'model' } });
  await expect(work).rejects.toThrow('account is no longer active');
  expect(ensure).not.toHaveBeenCalled(); expect(submit).not.toHaveBeenCalled();
});

test('New bot ignores a bot being browsed and uses the captured new selection UUID', async () => {
  const value = context(); value.destination = { kind: 'tasks', conversationId: null };
  value.tasks.homeAgent = { harnessId: 'pi', modelId: 'model' };
  ensure.mockResolvedValue({ binding: { sessionId: 'new-bot' } });
  await admitVoiceRequest(value, 'New request', id => id);
  expect(get).not.toHaveBeenCalled();
  expect(ensure).toHaveBeenCalledWith('home-scope', { conversationId: null, harnessId: 'pi', modelId: 'model' }, 'selection-uuid', expect.any(String));
});

test('one New bot ticket pins its resolved fallback agent across later last-used agent changes', async () => {
  const value = context(); value.destination = { kind: 'tasks', conversationId: null };
  value.tasks.homeAgent = null;
  value.ready = [{ harnessId: 'pi', name: 'Pi', models: [] }, { harnessId: 'codex', name: 'Codex', models: [] }];
  let pinned: { harnessId: string; modelId: string | null } | null = null;
  value.tasks.pinNewAgent = agent => pinned ??= agent;
  value.last = { harnessId: 'pi', modelId: null };
  await admitVoiceRequest(value, 'First', id => id);
  value.last = { harnessId: 'codex', modelId: null };
  await admitVoiceRequest(value, 'Second', id => id);
  expect(ensure.mock.calls.map(call => call[1])).toEqual([
    { conversationId: null, harnessId: 'pi', modelId: null },
    { conversationId: null, harnessId: 'pi', modelId: null },
  ]);
});
