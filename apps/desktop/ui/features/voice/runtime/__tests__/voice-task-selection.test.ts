import { expect, test, vi } from 'vitest';
import { admitVoiceRequest, type AdmissionContext } from '../voice-admission.js';
import type { AgentChoice } from '../../model/destination.js';

const name = (id: string): string => id;
const codex = { harnessId: 'codex', modelId: 'gpt-5' };
const pi = { harnessId: 'pi', modelId: null };
type Ready = { binding: { sessionId: string } };

function setup(pick: AgentChoice | null, conversationId: string | null = 'original') {
  const ensure = vi.fn();
  const ensurePersonal = vi.fn(async (_scope: string | null, request: { conversationId: string | null }): Promise<Ready> => ({
    binding: { sessionId: request.conversationId ?? 'prepared' },
  }));
  const resolvePersonal = vi.fn(async () => ({ conversationId: 'original', scopeId: 'bot-scope', agent: codex }));
  const context: AdmissionContext<Ready> = {
    destination: { kind: 'tasks', conversationId }, ready: [
      { ...codex, name: 'Codex', models: ['gpt-5', 'gpt-6'] },
      { ...pi, name: 'Pi', models: [] },
    ], last: null, project: null, other: null,
    tasks: {
      scopeId: 'scope', openTask: { conversationId: 'browsed', agent: pi }, homeAgent: pi,
      pick, ensure, ensurePersonal, resolvePersonal, creationRequestId: 'selection-uuid', submit: vi.fn(async () => undefined),
    },
  };
  return { context, ensure, ensurePersonal, resolvePersonal };
}

test('choosing a different voice agent for explicit New bot never resumes the browsed bot', async () => {
  const { context, ensure, ensurePersonal, resolvePersonal } = setup(pi, null);
  await admitVoiceRequest(context, 'next request', name);
  expect(ensurePersonal).toHaveBeenCalledExactlyOnceWith('scope', { conversationId: null, ...pi }, 'selection-uuid', expect.any(String));
  expect(resolvePersonal).not.toHaveBeenCalled();
  expect(ensure).not.toHaveBeenCalled();
});

test('a selected bot uses the same conversation after changing models', async () => {
  const changed = { ...codex, modelId: 'gpt-6' };
  const { context, ensure, ensurePersonal, resolvePersonal } = setup(changed);
  // The native engine change updates this same owned record before delivery can continue.
  resolvePersonal.mockResolvedValue({ conversationId: 'original', scopeId: 'bot-scope', agent: changed });
  expect((await admitVoiceRequest(context, 'next', name)).sessionId).toBe('original');
  expect(ensurePersonal).toHaveBeenLastCalledWith('bot-scope', { conversationId: 'original', ...changed }, 'selection-uuid', expect.any(String));
  resolvePersonal.mockResolvedValue({ conversationId: 'original', scopeId: 'bot-scope', agent: codex });
  context.tasks.pick = codex;
  expect((await admitVoiceRequest(context, 'continue', name)).sessionId).toBe('original');
  expect(ensurePersonal).toHaveBeenLastCalledWith('bot-scope', { conversationId: 'original', ...codex }, 'selection-uuid', expect.any(String));
  expect(ensure).not.toHaveBeenCalled();
});

test('a different Home default and the browsed bot never replace the selected bot', async () => {
  const { context, ensurePersonal, resolvePersonal } = setup(null);
  await admitVoiceRequest(context, 'continue', name);
  expect(resolvePersonal).toHaveBeenCalledExactlyOnceWith('original');
  expect(ensurePersonal).toHaveBeenCalledExactlyOnceWith('bot-scope', { conversationId: 'original', ...codex }, 'selection-uuid', expect.any(String));
});

test('a default-model agent pick continues the selected bot with its resolved concrete model', async () => {
  const { context, ensurePersonal } = setup({ harnessId: 'codex', modelId: null });
  await admitVoiceRequest(context, 'continue', name);
  expect(ensurePersonal).toHaveBeenCalledExactlyOnceWith('bot-scope', { conversationId: 'original', ...codex }, 'selection-uuid', expect.any(String));
});

test('New bot refuses an explicitly picked unavailable agent instead of reusing the browsed bot', async () => {
  const { context, ensurePersonal, resolvePersonal } = setup({ harnessId: 'missing', modelId: null }, null);
  await expect(admitVoiceRequest(context, 'next', name)).rejects.toThrow("missing isn't ready");
  expect(resolvePersonal).not.toHaveBeenCalled();
  expect(ensurePersonal).not.toHaveBeenCalled();
});
