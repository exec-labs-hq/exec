import { expect, test } from 'vitest';
import { markdownTitleCandidate } from '../markdown-name.js';

test('the first candidate is the title itself and later ones add an increasing suffix', () => {
  expect(markdownTitleCandidate('untitled.md', 1)).toBe('untitled.md');
  expect(markdownTitleCandidate('untitled.md', 2)).toBe('untitled-2.md');
  expect(markdownTitleCandidate('untitled.md', 10)).toBe('untitled-10.md');
});

test('the suffix goes before the extension and the person\'s own digits are kept', () => {
  expect(markdownTitleCandidate('Plan-2024.md', 2)).toBe('Plan-2024-2.md');
  expect(markdownTitleCandidate('Notes.MD', 3)).toBe('Notes-3.MD');
});

test('a title without an extension is suffixed without inventing one', () => {
  expect(markdownTitleCandidate('Essay', 2)).toBe('Essay-2');
});
