import { expect, test } from 'vitest';

import { parentWorkspaceEntryDirectory } from '../model/workspace-entry-actions.js';

test('workspace entry actions retain the immediate parent directory for files and folders', () => {
  expect(parentWorkspaceEntryDirectory('/workspace/src/file.ts')).toBe('/workspace/src');
  expect(parentWorkspaceEntryDirectory('C:\\workspace\\src\\file.ts')).toBe('C:/workspace/src');
  expect(parentWorkspaceEntryDirectory('/workspace')).toBe('/workspace');
});
