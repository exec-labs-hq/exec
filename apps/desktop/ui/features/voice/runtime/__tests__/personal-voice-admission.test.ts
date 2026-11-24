import { beforeEach, expect, test, vi } from 'vitest';
import { admitVoiceRequest, type AdmissionContext } from '../voice-admission.js';
import { BOT_ENGINE_FIXED, BOT_UNAVAILABLE, NO_BOT_CHOSEN } from '../personal-voice-admission.js';

interface Ready { binding: { sessionId: string } }
const get = vi.fn();
const ensure = vi.fn();
const submit = vi.fn();
const promoted = vi.fn();
const context = (): AdmissionContext<Ready> => ({
  destination: { kind: 'tasks', conversationId: 'selected-bot' },
  ready: [{ harnessId: 'pi', name: 'Pi', models: ['model'] }], last: null,
  tasks: {
    homeAgent: { harnessId: 'another-agent', modelId: null },
    openTask: { conversationId: 'browsed-bot', agent: { harnessId: 'another-agent', modelId: null } },
    pick: null, ensure: vi.fn(), ensurePersonal: ensure, resolvePersonal: get, submit,
    onAdmitted: promoted,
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
  expect(ensure).toHaveBeenCalledWith({
    conversationId: 'selected-bot', harnessId: 'pi', modelId: 'model',
  }, expect.any(String));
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

test('a call with no bot chosen refuses and never creates one', async () => {
  const value = context(); value.destination = { kind: 'tasks', conversationId: null };
  value.tasks.homeAgent = { harnessId: 'pi', modelId: 'model' };
  await expect(admitVoiceRequest(value, 'New request', id => id)).rejects.toThrow(NO_BOT_CHOSEN);
  expect(get).not.toHaveBeenCalled(); expect(ensure).not.toHaveBeenCalled(); expect(submit).not.toHaveBeenCalled();
});
