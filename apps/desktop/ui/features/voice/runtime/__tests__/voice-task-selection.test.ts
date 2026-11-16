import { expect, test, vi } from 'vitest';
import { admitVoiceRequest, type AdmissionContext } from '../voice-admission.js';
import type { AgentChoice } from '../../model/destination.js';

const name = (id: string): string => id;
const codex = { harnessId: 'codex', modelId: 'gpt-5' };
const pi = { harnessId: 'pi', modelId: null };
type Ready = { binding: { sessionId: string } };

function setup(pick: AgentChoice | null) {
  const ensure = vi.fn(async (): Promise<Ready> => ({ binding: { sessionId: 'prepared' } }));
  const context: AdmissionContext<Ready> = {
    destination: { kind: 'tasks' }, ready: [
      { ...codex, name: 'Codex', models: ['gpt-5', 'gpt-6'] },
      { ...pi, name: 'Pi', models: [] },
    ], last: null, project: null, other: null,
    tasks: {
      scopeId: 'scope', openTask: { conversationId: 'original', agent: codex }, homeAgent: pi,
      pick, ensure, submit: vi.fn(async () => undefined),
    },
  };
  return { context, ensure };
}

test('a different explicit voice agent starts a new Task without changing the original binding', async () => {
  const { context, ensure } = setup(pi);
  await admitVoiceRequest(context, 'next request', name);
  expect(ensure).toHaveBeenCalledWith('scope', { conversationId: null, ...pi }, false);
  expect(context.tasks.openTask?.agent).toEqual(codex);
});

test('an explicit model change starts a new Task while a matching selection continues it', async () => {
  const { context, ensure } = setup({ ...codex, modelId: 'gpt-6' });
  await admitVoiceRequest(context, 'next', name);
  expect(ensure).toHaveBeenLastCalledWith('scope', { conversationId: null, harnessId: 'codex', modelId: 'gpt-6' }, false);
  context.tasks.pick = codex;
  await admitVoiceRequest(context, 'continue', name);
  expect(ensure).toHaveBeenLastCalledWith('scope', { conversationId: 'original', ...codex }, true);
});

test('a different Home default alone never replaces the Task being continued', async () => {
  const { context, ensure } = setup(null);
  await admitVoiceRequest(context, 'continue', name);
  expect(ensure).toHaveBeenCalledWith('scope', { conversationId: 'original', ...codex }, true);
});

test('a default-model agent pick continues the Task after its default has resolved to a concrete model', async () => {
  const { context, ensure } = setup({ harnessId: 'codex', modelId: null });
  await admitVoiceRequest(context, 'continue', name);
  expect(ensure).toHaveBeenCalledWith('scope', { conversationId: 'original', ...codex }, true);
});

test('an explicitly picked unavailable agent is refused instead of falling back to the open Task', async () => {
  const { context, ensure } = setup({ harnessId: 'missing', modelId: null });
  await expect(admitVoiceRequest(context, 'next', name)).rejects.toThrow("missing isn't ready");
  expect(ensure).not.toHaveBeenCalled();
});
