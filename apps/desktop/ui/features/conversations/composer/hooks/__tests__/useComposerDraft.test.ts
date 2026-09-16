import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const read = (path: string): string => readFileSync(resolve(here, path), 'utf8');
const input = read('../useComposerAttachmentInput.ts');
const draft = read('../useComposerDraftState.ts');
const externalRequests = read('../useComposerExternalRequests.ts');
const submission = read('../useComposerSubmission.ts');
const composer = read('../../components/HarnessComposer.tsx');
const controller = read('../useHarnessComposerController.ts');

test('the final draft owner applies one-shot Home handoffs without replacing live input', () => {
  expect(draft).toContain('if (!initialText || initialText === appliedInitialTextRef.current) return;');
  expect(draft).toContain('current.length === 0 ? [...initialPastedTextAttachments] : current');
  expect(draft).toContain("setText('');");
  expect(draft).toContain('setAttachments([]);');
});

test('the final input owner keeps paths first and preserves a full attachment row paste', () => {
  expect(input).toContain('const looksLikeSinglePath');
  expect(input).toContain('if (valid.length > 0) {');
  expect(input).toContain('if (!pastedTextAttachment || attachments.length >= MAX_ATTACHMENTS) return;');
  expect(input).toContain('useTauriFileDrop(handleTauriDrop, handleTauriDragOver, composerRef);');
});

test('the final external-request owner answers requests once and clears stale errors', () => {
  expect(externalRequests).toContain('submitRequest.id === handledSubmitRequestRef.current');
  expect(externalRequests).toContain('sendFailure.id === handledSendFailureRef.current');
  expect(externalRequests).toContain('const canSend = !disabled && !isWorking && !captureMode;');
  expect(externalRequests).toContain('setSendError(null);');
  expect(externalRequests).toContain('current.trim() ? current : submitRequest.text');
  expect(externalRequests).toContain('inputRef.current?.focus();');
});

test('the final send controller preserves delivery order and only clears after success', () => {
  const capture = submission.indexOf('if (captureMode)');
  const terminalAgent = submission.indexOf('if (terminalAgent)');
  const terminalDestination = submission.indexOf('if (terminalDestination)');
  const command = submission.indexOf("typed.startsWith('/')");
  const managed = submission.indexOf('await onSubmitText(');

  expect(capture).toBeGreaterThan(0);
  expect(capture).toBeLessThan(terminalAgent);
  expect(terminalAgent).toBeLessThan(terminalDestination);
  expect(terminalDestination).toBeLessThan(command);
  expect(command).toBeLessThan(managed);
  expect(submission).toContain('setSendError({ message: errorMessage(reason, SEND_FAILURE_FALLBACK), text: draft });');
  expect(submission).toContain('await sendComposer(text);');
});

test('the final Composer controller composes draft and submission state behind the Console adapter', () => {
  expect(composer).toContain('useHarnessComposerController');
  expect(controller).toContain("from './useComposerDraftState.js'");
  expect(controller).toContain("from './useComposerAttachmentInput.js'");
  expect(controller).toContain("from './useComposerExternalRequests.js'");
  expect(controller).toContain("from './useComposerSubmission.js'");
  expect(composer).not.toContain('const handlePaste =');
  expect(composer).not.toContain('const handledSubmitRequestRef =');
  expect(composer).not.toContain('const sendComposer =');
});
