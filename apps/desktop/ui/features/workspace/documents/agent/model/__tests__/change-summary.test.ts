import { expect, test } from 'vitest';
import { documentChangeSummary } from '../change-summary.js';

test('the summary names the verified first heading and distinguishes a creation from an update', () => {
  expect(documentChangeSummary('', '# AI agents\n\nAn essay.')).toBe('Created “AI agents”.');
  expect(documentChangeSummary('Old notes', '## **New notes** ##\n\nRevised.')).toBe('Updated “New notes”.');
  expect(documentChangeSummary('', 'A paragraph without a heading.')).toBe('Created this document.');
  expect(documentChangeSummary('Old', '```md\n# Not a title\n```')).toBe('Updated this document.');
  expect(documentChangeSummary('', `# ${'x'.repeat(101)}`)).toBe('Created this document.');
  expect(documentChangeSummary('Old', '# Windows title\r\n\r\nBody')).toBe('Updated “Windows title”.');
});
