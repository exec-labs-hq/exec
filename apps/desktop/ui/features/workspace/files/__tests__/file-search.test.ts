import { expect, test } from 'vitest';

import { createNameMatcher, createPathMatcher, relativePath } from '../model/file-search.js';

test('file search protects invalid regular expressions and keeps matching options deterministic', () => {
  const invalid = createNameMatcher('(', { matchCase: false, wholeWord: false, useRegex: true });
  expect(invalid?.('anything')).toBe(false);

  const wholeWord = createNameMatcher('app', { matchCase: false, wholeWord: true, useRegex: false });
  expect(wholeWord?.('App.ts')).toBe(true);
  expect(wholeWord?.('application.ts')).toBe(false);
});

test('file search applies include and exclude globs to normalized relative paths', () => {
  const allowed = createPathMatcher('src/**, *.ts', '*.test.ts, dist/**');
  expect(relativePath('/workspace', '/workspace/src/app.ts')).toBe('src/app.ts');
  expect(allowed('src/app.ts')).toBe(true);
  expect(allowed('src/app.test.ts')).toBe(false);
  expect(allowed('dist/app.ts')).toBe(false);
});
