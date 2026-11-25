import { expect, test, vi } from 'vitest';

import { parseMessageAttachments } from '../../attachments/public.js';
import { useComposerSubmission } from '../useComposerSubmission.js';

const ready = { binding: { sessionId: 'session-1' }, commands: [], models: [] };
const history = 'You: Plan a trip\nAssistant: Where to?';
const chip = { id: 'fork:1', label: 'Earlier task', detail: 'Continue', text: '', pastedText: history };

function options(overrides: Record<string, unknown> = {}) {
  return {
    attachments: [], captureMode: false, clearDraft: vi.fn(), clearDraftIfUnchanged: vi.fn(), clearPendingSwitch: vi.fn(), commands: [],
    contextItems: [chip], ensureSession: vi.fn(async () => ready), harnessId: 'codex', hasPendingSwitch: false,
    homeWorkMode: 'plan', isPassThroughMode: false, isSubmitDisabled: false, isUnavailable: false,
    onCapture: vi.fn(), onContextConsumed: vi.fn(), onInvokeCommand: vi.fn(), onSubmitText: vi.fn(async () => undefined),
    onSubmitToTerminalAgent: vi.fn(), onSubmitToTerminalTab: vi.fn(), selectedEffort: null, setHomeNotice: vi.fn(),
    setSendError: vi.fn(), setSubmitting: vi.fn(), submitting: false, terminalAgent: null, terminalDestination: null,
    terminalRequiresRepository: false, text: '', ...overrides,
  } as never;
}

test('a context chip with pasted text goes out as an ordinary pasted-text attachment, not as message text', async () => {
  const onSubmitText = vi.fn(async () => undefined);
  const onContextConsumed = vi.fn();
  await useComposerSubmission(options({ onSubmitText, onContextConsumed })).sendComposer('Now add Florence');
  const [text, pasted, display] = onSubmitText.mock.calls[0] as unknown as [string, { text: string }[], string];
  expect(text).toBe('Now add Florence');
  expect(pasted.map((attachment) => attachment.text)).toEqual([history]);
  expect(display).toBe('Attached 1 file:\nPasted text.txt\n\nNow add Florence');
  expect(text).not.toContain('Plan a trip');
  expect(onContextConsumed).toHaveBeenCalledOnce();
});

test('the stored display text parses into the normal card plus only what the person typed', () => {
  const parsed = parseMessageAttachments('Attached 1 file:\nPasted text.txt\n\nNow add Florence');
  expect(parsed.attachments).toEqual([expect.objectContaining({ name: 'Pasted text.txt', isPastedText: true })]);
  expect(parsed.cleanPrompt).toBe('Now add Florence');
});

test('a chip and a pasted draft attachment are both sent, and a failed send keeps the chip for retry', async () => {
  const draftPaste = { kind: 'pasted-text', id: 'p1', name: 'Pasted text.txt', text: 'draft body' };
  const onSubmitText = vi.fn(async (..._args: unknown[]) => { throw new Error('offline'); });
  const onContextConsumed = vi.fn();
  const clearDraft = vi.fn();
  const setSendError = vi.fn();
  await useComposerSubmission(options({ attachments: [draftPaste], onSubmitText, onContextConsumed, clearDraft, setSendError })).sendComposer('Go');
  const pasted = onSubmitText.mock.calls[0]![1] as unknown as { text: string }[];
  expect(pasted.map((attachment) => attachment.text)).toEqual([history, 'draft body']);
  expect(onContextConsumed).not.toHaveBeenCalled();
  expect(clearDraft).not.toHaveBeenCalled();
  expect(setSendError).toHaveBeenCalledWith(expect.objectContaining({ text: 'Go' }));
});

test('a slash-looking instruction is not run as a command while a fork chip is attached', async () => {
  const onInvokeCommand = vi.fn();
  const onSubmitText = vi.fn(async () => undefined);
  const command = { id: 's', slash: '/status', title: 'Status', executable: true };
  const ensureSession = vi.fn(async () => ({ ...ready, commands: [command] }));
  await useComposerSubmission(options({ commands: [command], ensureSession, onInvokeCommand, onSubmitText })).sendComposer('/status now');
  expect(onInvokeCommand).not.toHaveBeenCalled();
  expect(onSubmitText).toHaveBeenCalledOnce();
});

test('a fork attachment counts toward the existing attachment limit without dropping a draft', async () => {
  const attachments = Array.from({ length: 10 }, (_, index) => ({
    kind: 'pasted-text', id: `paste-${index}`, name: 'Pasted text.txt', text: 'draft body',
  }));
  const ensureSession = vi.fn(async () => ready);
  const onSubmitText = vi.fn();
  const clearDraft = vi.fn();
  const setSendError = vi.fn();
  await useComposerSubmission(options({ attachments, ensureSession, onSubmitText, clearDraft, setSendError })).sendComposer('Continue');
  expect(ensureSession).not.toHaveBeenCalled();
  expect(onSubmitText).not.toHaveBeenCalled();
  expect(clearDraft).not.toHaveBeenCalled();
  expect(setSendError).toHaveBeenCalledWith(expect.objectContaining({
    message: expect.stringContaining('10'), text: 'Continue',
  }));
});
