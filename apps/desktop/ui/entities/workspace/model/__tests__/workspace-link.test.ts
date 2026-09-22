import { expect, test } from 'vitest';

import { classifyWorkspaceLink, isExternalHttpUrl } from '../workspace-link.js';

test('classifies only absolute HTTP(S) URLs as external links', () => {
  expect(isExternalHttpUrl('https://docs.exec.example/skills')).toBe(true);
  expect(isExternalHttpUrl('http://localhost:5173/console')).toBe(true);
  expect(isExternalHttpUrl('file:///private/example.txt')).toBe(false);
  expect(isExternalHttpUrl('mailto:help@exec.example')).toBe(false);
  expect(isExternalHttpUrl('https://')).toBe(false);
});

test('accepts simple workspace-relative file references only', () => {
  expect(classifyWorkspaceLink('src/auth/Login.tsx')).toEqual({
    kind: 'workspace-file',
    relativePath: 'src/auth/Login.tsx',
  });
  expect(classifyWorkspaceLink('./README.md')).toEqual({
    kind: 'workspace-file',
    relativePath: 'README.md',
  });
});

test.each([
  '/private/example.txt',
  '../outside.txt',
  'src/../secret.txt',
  'file:///private/example.txt',
  'exec:open',
  'src\\windows.ts',
  'src/file.ts#L10',
])('keeps unsafe or non-file workspace targets as plain text: %s', (href) => {
  expect(classifyWorkspaceLink(href)).toEqual({ kind: 'plain' });
});
