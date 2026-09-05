import assert from 'node:assert/strict';
import test from 'node:test';
import { markdownTitleCanSave } from '../ui/console/editor/DocumentToolbar.js';

test('Markdown title controls refuse blank and hidden names before invoking save', () => {
  for (const title of ['', '   ', '.md', '.hidden', 'notes.', 'notes ', 'folder/name']) {
    assert.equal(markdownTitleCanSave(title), false, `${title || '<empty>'} must not be submitted`);
  }
});

test('Markdown title controls retain ordinary dotted file stems', () => {
  assert.equal(markdownTitleCanSave('design.v2'), true);
});
