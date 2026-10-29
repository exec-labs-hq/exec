import { expect, test } from 'vitest';
import { worktreeDisplayName, worktreeNameFromPrompt } from '../worktree-name.js';

test('the first task yields a concise label independent of technical branch names', () => {
  expect(worktreeNameFromPrompt('Please fix the sidebar layout and keyboard navigation')).toBe('fix the sidebar layout and keyboard navigation');
  expect(
    worktreeNameFromPrompt(
      'Artifact QA. Create a complete markdown specification and architecture diagram for the service',
    ),
  ).toBe('Artifact QA. Create a complete markdown…');
  expect(
    worktreeNameFromPrompt(
      'Use only the exec memory tools to record and retrieve project decisions across sessions',
    ),
  ).toBe('Use only the exec memory tools to record…');
  expect(worktreeNameFromPrompt('Add dark mode')).toBe('Add dark mode');
  expect(worktreeDisplayName({ title: 'Fix project search performance', createdAt: 1 })).toBe('Fix project search performance');
  const fallback = worktreeDisplayName({ title: 'wt-a1234', createdAt: 1 });
  expect(fallback).toMatch(/^Workspace /u);
  expect(fallback).not.toContain('wt-');
  expect(fallback.split(' ')).toHaveLength(4);

  expect(
    worktreeNameFromPrompt('Attached 1 file:\nPasted text.txt', [
      { text: 'Please refactor the orchestration session popover design' },
    ]),
  ).toBe('refactor the orchestration session popover…');
  expect(worktreeDisplayName({ title: 'Attached 1 file: Pasted', createdAt: 1 })).toMatch(/^Workspace /u);
});
