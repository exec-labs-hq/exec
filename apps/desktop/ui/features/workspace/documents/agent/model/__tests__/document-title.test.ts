import { expect, test } from 'vitest';
import { generatedDocumentTitle } from '../document-title.js';

test('an untitled document is named from its heading in at most four words', () => {
  expect(generatedDocumentTitle('untitled-2.md', '# AI Agents at Work\n\nBody')).toBe('AI Agents at Work.md');
  expect(generatedDocumentTitle('untitled.md', '## The Quiet Rise of Small Models\r\n')).toBe('The Quiet Rise of.md');
  expect(generatedDocumentTitle('Untitled-10.MD', '# **Bold** idea')).toBe('Bold idea.md');
});

test('a chosen name, a missing heading and unsafe characters never produce a surprising file', () => {
  expect(generatedDocumentTitle('Essay.md', '# New title')).toBeNull();
  expect(generatedDocumentTitle('untitled.md', 'No heading here')).toBeNull();
  expect(generatedDocumentTitle('untitled.md', '# a/b: c?')).toBe('a b c.md');
  expect(generatedDocumentTitle('untitled.md', '# ...')).toBeNull();
});
