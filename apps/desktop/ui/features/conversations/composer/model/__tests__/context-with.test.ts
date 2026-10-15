import { expect, test } from 'vitest';
import { withContext, type ComposerContextItem } from '../context.js';

const item = (text: string, id = text): ComposerContextItem => ({ id, label: id, detail: id, text });

test('an item with empty text adds neither text nor a separator', () => {
  expect(withContext([item('', 'frame')], 'Make it warmer')).toBe('Make it warmer');
  expect(withContext([item('', 'a'), item('Finding', 'b')], 'Fix it')).toBe('Finding\n\n---\n\nFix it');
});

test('chips alone with no typed words stay empty so the empty-draft guard stops the send', () => {
  expect(withContext([item('', 'a'), item('', 'b')], '')).toBe('');
});

test('items that carry text keep the existing attached-then-typed layout', () => {
  expect(withContext([item('One'), item('Two')], 'Go')).toBe('One\n\n---\n\nTwo\n\n---\n\nGo');
  expect(withContext([item('One')], '')).toBe('One');
});
