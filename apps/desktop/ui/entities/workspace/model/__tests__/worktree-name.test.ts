import { expect, test } from 'vitest';
import { worktreeDisplayName, worktreeNameFromPrompt } from '../worktree-name.js';

test('the first task yields a concise label independent of technical branch names', () => {
  expect(worktreeNameFromPrompt('Please fix the sidebar layout and keyboard navigation')).toBe('fix the sidebar layout');
  expect(worktreeNameFromPrompt('Add dark mode')).toBe('Add dark mode');
  expect(worktreeDisplayName({ title: 'Fix project search performance', createdAt: 1 })).toBe('Fix project search performance');
  const fallback = worktreeDisplayName({ title: 'wt-a1234', createdAt: 1 });
  expect(fallback).toMatch(/^Workspace /u);
  expect(fallback).not.toContain('wt-');
  expect(fallback.split(' ')).toHaveLength(4);
});
