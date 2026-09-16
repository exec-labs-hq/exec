import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { markdownTitleCanSave } from '../ui/features/workspace/documents/toolbar/public.js';

function read(relativePath: string): string {
  return readFileSync(new URL(relativePath, import.meta.url), 'utf8');
}

test('Markdown title controls refuse blank and hidden names before invoking save', () => {
  for (const title of ['', '   ', '.md', '.hidden', 'notes.', 'notes ', 'folder/name']) {
    assert.equal(markdownTitleCanSave(title), false, `${title || '<empty>'} must not be submitted`);
  }
});

test('Markdown title controls retain ordinary dotted file stems', () => {
  assert.equal(markdownTitleCanSave('design.v2'), true);
});

test('the final document toolbar retains mode, formatting, and keyboard ownership', () => {
  const toolbar = read('../ui/features/workspace/documents/toolbar/components/DocumentToolbar.tsx');
  const formatting = read('../ui/features/workspace/documents/toolbar/components/MarkdownFormatControls.tsx');

  assert.match(toolbar, /mode === 'developer' && <MarkdownFormatControls canvas=\{canvas\} readOnly=\{readOnly\} \/>/);
  assert.match(toolbar, /<DocumentModeButton mode=\{mode\} onChange=\{onModeChange\} \/>/);
  assert.match(formatting, /role="toolbar"/);
  assert.match(formatting, /onKeyDown=\{moveToolbarFocus\}/);
  assert.match(formatting, /onMouseDown=\{\(event\) => event\.preventDefault\(\)\}/);
  assert.match(formatting, /onFocusCapture=/);
  assert.match(formatting, /WorkspacePopoverMenu/);
  assert.doesNotMatch(formatting, /console\//);
});
