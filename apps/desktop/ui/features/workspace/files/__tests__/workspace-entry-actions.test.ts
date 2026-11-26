import { describe, expect, it, test } from 'vitest';

import { isManagedResourceEntry, parentWorkspaceEntryDirectory } from '../model/workspace-entry-actions.js';

test('workspace entry actions retain the immediate parent directory for files and folders', () => {
  expect(parentWorkspaceEntryDirectory('/workspace/src/file.ts')).toBe('/workspace/src');
  expect(parentWorkspaceEntryDirectory('C:\\workspace\\src\\file.ts')).toBe('C:/workspace/src');
  expect(parentWorkspaceEntryDirectory('/workspace')).toBe('/workspace');
});

describe('managed resource folders', () => {
  const root = '/repo';
  it.each([
    '/repo/canvases/first-cut', '/repo/editor/first-cut', '/repo/artifacts/first-cut', '/repo/editor', '/repo/.exec',
    '/repo/.exec/design/first-cut', '/repo/.exec/editor/first-cut', '/repo/.exec/artifacts', '/repo/editor/first-cut/',
  ])('protects %s without any title catalogue', (path) => {
    expect(isManagedResourceEntry(root, path)).toBe(true);
  });
  it.each([
    '/repo/src', '/repo/src/artifacts', '/repo/notes/plain', '/repo/editor/first-cut/canvas.json', '/repo/editors/first-cut',
    '/other/editor/first-cut', '/repo',
  ])('leaves %s alone', (path) => {
    expect(isManagedResourceEntry(root, path)).toBe(false);
  });
  it('protects nothing without a root', () => {
    expect(isManagedResourceEntry(null, '/repo/editor/first-cut')).toBe(false);
  });
});
