import { expect, test, vi } from 'vitest';

import { useComposerSubmission } from '../useComposerSubmission.js';

const command = { id: 'status', slash: '/status', title: 'Status', executable: true };
const ready = { binding: { sessionId: 'session-1' }, commands: [command], models: [] };

function options(overrides: Record<string, unknown> = {}) {
  return {
    attachments: [],
    captureMode: false,
    clearDraft: vi.fn(),
    clearDraftIfUnchanged: vi.fn(),
    clearPendingSwitch: vi.fn(),
    commands: [],
    contextItems: [],
    ensureSession: vi.fn(async () => ready),
    harnessId: 'codex',
    hasPendingSwitch: false,
    homeWorkMode: 'plan',
    isPassThroughMode: false,
    isSubmitDisabled: false,
    isUnavailable: false,
    onCapture: vi.fn(),
    onContextConsumed: vi.fn(),
    onInvokeCommand: vi.fn(async () => undefined),
    onSubmitText: vi.fn(async () => undefined),
    onSubmitToTerminalAgent: vi.fn(async () => undefined),
    onSubmitToTerminalTab: vi.fn(async () => undefined),
    selectedEffort: null,
    setHomeNotice: vi.fn(),
    setSendError: vi.fn(),
    setSubmitting: vi.fn(),
    submitting: false,
    terminalAgent: null,
    terminalDestination: null,
    terminalRequiresRepository: false,
    text: '',
    ...overrides,
  } as never;
}

test('a recognized slash command executes before managed text and only resets the draft after success', async () => {
  const ensureSession = vi.fn(async () => ready);
  const onInvokeCommand = vi.fn(async () => undefined);
  const onSubmitText = vi.fn(async () => undefined);
  const clearDraft = vi.fn();
  const onContextConsumed = vi.fn();
  const input = options({ commands: [command], clearDraft, ensureSession, onContextConsumed, onInvokeCommand, onSubmitText });
  const controller = useComposerSubmission(input);

  await controller.sendComposer('/status current');

  expect(ensureSession).toHaveBeenCalledOnce();
  expect(onInvokeCommand).toHaveBeenCalledWith('session-1', 'status', '/status', 'current');
  expect(onSubmitText).not.toHaveBeenCalled();
  expect(clearDraft).toHaveBeenCalledOnce();
  expect(onContextConsumed).not.toHaveBeenCalled();
});

test('a managed send retains its exact retry payload after failure', async () => {
  const clearDraft = vi.fn();
  const onContextConsumed = vi.fn();
  const onSubmitText = vi.fn(async () => { throw new Error('not now'); });
  const setSendError = vi.fn();
  const setSubmitting = vi.fn();
  const input = options({ clearDraft, onContextConsumed, onSubmitText, setSendError, setSubmitting });
  const controller = useComposerSubmission(input);

  await controller.sendComposer('Retry this exact task.');

  expect(clearDraft).not.toHaveBeenCalled();
  expect(onContextConsumed).not.toHaveBeenCalled();
  expect(setSendError).toHaveBeenLastCalledWith(expect.objectContaining({
    message: 'Try sending it again.',
    text: 'Retry this exact task.',
  }));
  expect(setSubmitting).toHaveBeenLastCalledWith(false);
});

test('sending to markdown preserves the chosen agent and bypasses the chat session', async () => {
  const ensureSession = vi.fn(async () => ready);
  const onSubmit = vi.fn(async () => undefined);
  const clearDraft = vi.fn();
  const input = options({
    documentTarget: { tabId: 'doc', title: 'Essay.md', onSubmit },
    modelId: 'gpt-6.1-sol', agentLabel: 'Codex', selectedEffort: 'medium',
    ensureSession, clearDraft,
  });
  await useComposerSubmission(input).sendComposer('Write a brief essay about AI agents.');
  expect(ensureSession).not.toHaveBeenCalled();
  expect(onSubmit).toHaveBeenCalledWith({
    instruction: 'Write a brief essay about AI agents.', harnessId: 'codex',
    modelId: 'gpt-6.1-sol', agentLabel: 'Codex', effort: 'medium',
  });
  expect(clearDraft).toHaveBeenCalledOnce();
});

test('terminal delivery retires the submitted draft after navigation and preserves it on failure', async () => {
  const { promise, resolve } = Promise.withResolvers<void>();
  const terminalAgent = { id: 'terminal:managed:codex', name: 'Codex', icon: 'codex' };
  const submit = vi.fn().mockReturnValueOnce(promise).mockRejectedValueOnce(new Error('Terminal could not start'));
  const clearDraftIfUnchanged = vi.fn();
  const onContextConsumed = vi.fn();
  const controller = useComposerSubmission(options({
    terminalAgent, onSubmitToTerminalAgent: submit, clearDraftIfUnchanged, onContextConsumed,
    isTargetCurrent: () => false,
  }));

  const sending = controller.sendComposer('Review the README.');
  expect(clearDraftIfUnchanged).not.toHaveBeenCalled();
  resolve();
  await sending;
  expect(clearDraftIfUnchanged).toHaveBeenCalledOnce();
  expect(onContextConsumed).not.toHaveBeenCalled();
  await controller.sendComposer('Retry after failure.');
  expect(clearDraftIfUnchanged).toHaveBeenCalledOnce();
});

test('a Swarm choice made before the chat existed is saved before the first message goes out', async () => {
  const order: string[] = [];
  const applySwarm = vi.fn(async () => { order.push('swarm'); });
  const onSubmitText = vi.fn(async () => { order.push('send'); });
  await useComposerSubmission(options({ applySwarm, onSubmitText })).sendComposer('Split this up.');
  expect(applySwarm).toHaveBeenCalledWith('session-1');
  expect(order).toEqual(['swarm', 'send']);
});

test('a message is not sent into a chat whose Swarm choice could not be saved', async () => {
  const onSubmitText = vi.fn(async () => undefined);
  const clearDraft = vi.fn();
  const setSendError = vi.fn();
  const applySwarm = vi.fn(async () => { throw new Error('down'); });
  await useComposerSubmission(options({ applySwarm, onSubmitText, clearDraft, setSendError })).sendComposer('Split this up.');
  expect(onSubmitText).not.toHaveBeenCalled();
  expect(clearDraft).not.toHaveBeenCalled();
  expect(setSendError).toHaveBeenCalledWith(expect.objectContaining({ text: 'Split this up.' }));
});

test('Home retains its draft and context when destination recovery is cancelled', async () => {
  const clearDraft = vi.fn(); const onContextConsumed = vi.fn();
  await useComposerSubmission(options({ captureMode: true, onCapture: async () => false, clearDraft, onContextConsumed })).sendComposer('Keep this request');
  expect(clearDraft).not.toHaveBeenCalled();
  expect(onContextConsumed).not.toHaveBeenCalled();
});

test('Home waits for accepted delivery before clearing a captured draft', async () => {
  let release!: () => void;
  const clearDraft = vi.fn();
  const onCapture = vi.fn(() => new Promise<void>(resolve => { release = resolve; }));
  const sending = useComposerSubmission(options({ captureMode: true, onCapture, clearDraft })).sendComposer('Wait for selection');
  expect(clearDraft).not.toHaveBeenCalled();
  release(); await sending;
  expect(clearDraft).toHaveBeenCalledOnce();
});

test('repository Home captures the exact Swarm choice instead of bypassing it', async () => {
  const applySwarm = vi.fn(); const onCapture = vi.fn(async () => true);
  await useComposerSubmission(options({ captureMode: true, onCapture, applySwarm, swarmEnabled: true })).sendComposer('Split this work');
  expect(onCapture).toHaveBeenCalledWith('Split this work', 'plan', [], 'Split this work',
    expect.objectContaining({ enabled: true, applyToSession: applySwarm }));
  expect(applySwarm).not.toHaveBeenCalled();
});

test('only an accepted managed send retires its saved Swarm draft', async () => {
  const acceptSwarm = vi.fn(); const applySwarm = vi.fn();
  const onSubmitText = vi.fn().mockRejectedValueOnce(new Error('Send failed')).mockResolvedValue(undefined);
  const input = options({ acceptSwarm, applySwarm, onSubmitText });
  await useComposerSubmission(input).sendComposer('Keep this choice');
  expect(acceptSwarm).not.toHaveBeenCalled();
  await useComposerSubmission(input).sendComposer('Keep this choice');
  expect(acceptSwarm).toHaveBeenCalledExactlyOnceWith('session-1');
});

test('surfaces clear user-safe guidance for subscription_required, needs_sign_in, and model_unavailable errors', async () => {
  for (const [code, expected] of [
    ['subscription_required', "Your Kimi Code plan doesn't include access right now. Check your Kimi Code subscription and try again."],
    ['needs_sign_in', 'Sign in to Kimi Code, then try again.'],
    ['model_unavailable', "The selected Kimi Code model isn't available on your current plan. Choose another model."],
  ] as const) {
    const setSendError = vi.fn();
    const onSubmitText = vi.fn(async () => {
      throw { code, message: 'internal detail never echoed', retryable: true };
    });
    await useComposerSubmission(
      options({ agentLabel: 'Kimi Code', onSubmitText, setSendError }),
    ).sendComposer('Ship this');
    expect(setSendError).toHaveBeenLastCalledWith(expect.objectContaining({ message: expected, text: 'Ship this' }));
  }
});

test('sends an Editor context to the agent without recording it as the person’s message', async () => {
  const onSubmitText = vi.fn(async () => undefined);
  const contextItems = [{
    id: 'video', label: 'Agent Relay', detail: 'Current video',
    text: 'Edit with video tools.', includeInTranscript: false,
  }];
  await useComposerSubmission(options({ contextItems, onSubmitText })).sendComposer('Add a title.');
  expect(onSubmitText).toHaveBeenCalledWith('Edit with video tools.\n\n---\n\nAdd a title.', [], 'Add a title.', ready, null);
});
