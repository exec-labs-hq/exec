import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const read = (path: string): string => readFileSync(resolve(here, path), 'utf8');
const attachments = read('../ComposerAttachments.tsx');
const overlay = read('../ComposerDropOverlay.tsx');
const composer = read('../HarnessComposer.tsx');
const controller = read('../../hooks/useHarnessComposerController.ts');

test('the final attachment leaves preserve non-interactive drop feedback and gutter padding', () => {
  expect(overlay).toContain('if (!active) return null;');
  expect(overlay).toContain('pointer-events-none');
  expect(overlay).toContain('Drop file to attach as path');
  expect(attachments).toContain('<PromptAttachmentChips');
  expect(attachments).toContain('<ComposerContextChips');
  expect(attachments).toContain("layout === 'home' ? 'px-0' : 'px-4'");
});

test('the final controller supplies attachment state and Console retains only leaf markup', () => {
  expect(composer).toContain("from './ComposerDropOverlay.js'");
  expect(composer).toContain("from './ComposerAttachments.js'");
  expect(composer).toContain('<ComposerDropOverlay {...controller.dropOverlay} />');
  expect(composer).toContain('<ComposerAttachments {...controller.attachments} />');
  expect(controller).toContain('onRemove: attachmentInput.remove');
  expect(controller).toContain('contextItems,\n      layout,');
  expect(controller).toContain('dropOverlay: { active: attachmentInput.dragOver }');
  expect(composer).not.toContain('<PromptAttachmentChips');
  expect(composer).not.toContain('Drop file to attach as path');
});
