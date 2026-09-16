import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  parseMessageAttachments,
  formatAttachmentDisplayForSubmit,
  createPromptAttachment,
  createPastedTextAttachment,
} from '../ui/features/conversations/composer/attachments/public.js';
import { attachmentKindDetails, formatByteCount } from '../ui/features/conversations/transcript/components/AttachmentCard.js';

const read = (relative: string): string =>
  readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8');

test('parseMessageAttachments parses Pasted text.txt header correctly', () => {
  const raw = 'Attached 1 file:\nPasted text.txt\n\nComputer Use task: verify the database credentials';
  const result = parseMessageAttachments(raw);

  assert.equal(result.hasAttachments, true);
  assert.equal(result.attachments.length, 1);
  const first = result.attachments[0]!;
  assert.equal(first.name, 'Pasted text.txt');
  assert.equal(first.isPastedText, true);
  assert.equal(first.path, undefined);
  assert.equal(result.cleanPrompt, 'Computer Use task: verify the database credentials');
});

test('parseMessageAttachments parses file path attachments correctly', () => {
  const raw = 'Attached 1 file:\n/Users/alice/projects/app/main.py\n\nExplain how this script works';
  const result = parseMessageAttachments(raw);

  assert.equal(result.hasAttachments, true);
  assert.equal(result.attachments.length, 1);
  const first = result.attachments[0]!;
  assert.equal(first.name, 'main.py');
  assert.equal(first.path, '/Users/alice/projects/app/main.py');
  assert.equal(first.isPastedText, false);
  assert.equal(result.cleanPrompt, 'Explain how this script works');
});

test('parseMessageAttachments handles multiple attachments cleanly', () => {
  const raw = 'Attached 2 files:\n/app/ui.tsx\n/app/server.go\n\nRefactor the IPC boundary';
  const result = parseMessageAttachments(raw);

  assert.equal(result.hasAttachments, true);
  assert.equal(result.attachments.length, 2);
  assert.equal(result.attachments[0]!.name, 'ui.tsx');
  assert.equal(result.attachments[0]!.path, '/app/ui.tsx');
  assert.equal(result.attachments[1]!.name, 'server.go');
  assert.equal(result.attachments[1]!.path, '/app/server.go');
  assert.equal(result.cleanPrompt, 'Refactor the IPC boundary');
});

test('parseMessageAttachments returns clean fallback when no attachments exist', () => {
  const raw = 'What is the status of the database migration?';
  const result = parseMessageAttachments(raw);

  assert.equal(result.hasAttachments, false);
  assert.equal(result.attachments.length, 0);
  assert.equal(result.cleanPrompt, 'What is the status of the database migration?');
});

test('parseMessageAttachments handles null or empty input safely', () => {
  assert.deepEqual(parseMessageAttachments(null), {
    hasAttachments: false,
    attachments: [],
    cleanPrompt: '',
  });
  assert.deepEqual(parseMessageAttachments(''), {
    hasAttachments: false,
    attachments: [],
    cleanPrompt: '',
  });
});

test('attachmentKindDetails identifies file types and pasted text badges', () => {
  const pasted = attachmentKindDetails('Pasted text.txt', true);
  assert.equal(pasted.badge, 'TXT');
  assert.equal(pasted.label, 'Pasted text');

  const python = attachmentKindDetails('script.py', false);
  assert.equal(python.badge, 'PY');
  assert.equal(python.label, 'File attachment');

  const img = attachmentKindDetails('screenshot.png', false);
  assert.equal(img.badge, 'PNG');
  assert.equal(img.label, 'Image attachment');
});

test('formatByteCount formats bytes into human readable units', () => {
  assert.equal(formatByteCount(null), null);
  assert.equal(formatByteCount(undefined), null);
  assert.equal(formatByteCount(0), null);
  assert.equal(formatByteCount(512), '512 B');
  assert.equal(formatByteCount(1024), '1.0 KB');
  assert.equal(formatByteCount(2048), '2.0 KB');
  assert.equal(formatByteCount(1048576), '1.0 MB');
});

test('AttachmentCard carries zero shadow classes and uses semantic surfaces', () => {
  const cardSource = read('../ui/features/conversations/transcript/components/AttachmentCard.tsx');

  assert.doesNotMatch(cardSource, /shadow-floating/);
  assert.doesNotMatch(cardSource, /shadow-panel/);
  assert.doesNotMatch(cardSource, /shadow-(?:sm|md|lg|xl|2xl)/);
  // Semantic card border and background
  assert.match(cardSource, /rounded-card/);
  assert.match(cardSource, /border-border/);
  assert.match(cardSource, /bg-card/);
});

test('the display formatter and parser round-trip mixed attachments and prompt', () => {
  const file1 = createPromptAttachment('/Users/alice/app/main.py');
  const pasted = createPastedTextAttachment('x'.repeat(250));
  const file2 = createPromptAttachment('/Users/alice/app/server.go');
  assert.ok(file1 && pasted && file2);

  const display = formatAttachmentDisplayForSubmit([file1, pasted, file2], 'Please review these');
  const parsed = parseMessageAttachments(display);

  assert.equal(parsed.hasAttachments, true);
  assert.equal(parsed.cleanPrompt, 'Please review these');
  assert.equal(parsed.attachments.length, 3);
  assert.equal(parsed.attachments[0]!.name, 'main.py');
  assert.equal(parsed.attachments[0]!.path, '/Users/alice/app/main.py');
  assert.equal(parsed.attachments[1]!.isPastedText, true);
  assert.equal(parsed.attachments[1]!.name, 'Pasted text.txt');
  assert.equal(parsed.attachments[1]!.path, undefined);
  assert.equal(parsed.attachments[2]!.name, 'server.go');
  assert.equal(parsed.attachments[2]!.path, '/Users/alice/app/server.go');
});

test('the display formatter and parser round-trip attachments with no typed prompt', () => {
  const file = createPromptAttachment('/repo/pkg/service.rs');
  assert.ok(file);

  const display = formatAttachmentDisplayForSubmit([file], '');
  const parsed = parseMessageAttachments(display);

  assert.equal(parsed.hasAttachments, true);
  assert.equal(parsed.cleanPrompt, '');
  assert.equal(parsed.attachments.length, 1);
  assert.equal(parsed.attachments[0]!.path, '/repo/pkg/service.rs');
});

test('OutputView enforces zero horizontal scroll and auto text-wrapping across resolutions', () => {
  const outputViewSource = read('../ui/features/workspace/documents/output/OutputView.tsx');

  // Must strictly disallow horizontal scroll
  assert.match(outputViewSource, /overflow-x-hidden/);
  assert.match(outputViewSource, /overflow-y-auto/);

  // Must wrap words and unbreakable sequences responsively
  assert.match(outputViewSource, /whitespace-pre-wrap/);
  assert.match(outputViewSource, /break-words/);
  assert.match(outputViewSource, /\[overflow-wrap:anywhere\]/);

  // Line number gutter must be unselectable so copying lines copies text only
  assert.match(outputViewSource, /w-10 shrink-0 select-none/);
  assert.match(outputViewSource, /select-text/);
});

test('HarnessThreadView routes attachment clicks to open workspace tab instead of modal', () => {
  const threadViewSource = read('../ui/features/conversations/transcript/components/HarnessThreadTimeline.tsx');
  const transcriptItemSource = read('../ui/features/conversations/transcript/components/TranscriptItem.tsx');
  const actionsSource = read('../ui/features/conversations/transcript/hooks/useTranscriptActions.ts');

  assert.match(threadViewSource, /import \{ TranscriptItem \} from '\.\/TranscriptItem\.js';/);
  assert.match(transcriptItemSource, /void onOpenAttachment\(item, parsed\.attachments, attachmentIndex\)/);
  assert.match(actionsSource, /const blockId = `attachment-\$\{item\.id\}-\$\{attachmentIndex\}`/);
  assert.match(actionsSource, /onOpenOutput\(\{/);
  assert.match(actionsSource, /artifacts\[pastedOrdinal\]/);
  // Must NOT render AttachmentInspectorModal
  assert.doesNotMatch(threadViewSource, /<AttachmentInspectorModal/);
});
