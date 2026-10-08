import { expect, test } from 'vitest';
import type { TaskSummary } from '../../../../entities/harness/model/tasks.js';
import type { Workspace } from '../../../../entities/workspace/model/workspace.js';
import { buildPaletteItems } from '../model/build-items.js';
import { formatAge } from '../model/format.js';
import { splitByMatches } from '../model/highlight.js';
import { createPaletteSource, RECENT_LIMIT } from '../model/source.js';

const task = (id: string, title: string, updatedAt: number, extra: Partial<TaskSummary> = {}): TaskSummary => ({
  conversationId: id, scopeId: 's', title, harnessDisplayName: 'Codex', modelDisplayName: null, state: 'idle', updatedAt, ...extra,
});

const workspace = {
  repositories: [{ id: 'r1', name: 'exec', path: '/code/exec', baseBranch: 'main' }],
  threads: [
    { id: 't1', repositoryId: 'r1', title: 'Fix search', branch: 'fix/search', state: 'active', lastActive: 5_000_000_000_000 },
    { id: 't2', repositoryId: 'r1', title: 'Old', branch: 'old', state: 'archived', lastActive: 1 },
  ],
} as unknown as Workspace;

const source = createPaletteSource(buildPaletteItems({
  workspace,
  tasks: [task('a', 'Refactor sidebar', 1_700_000_000), task('b', 'Archived', 1, { archivedAt: 2 })],
}));
const ids = (query: string): string[] => (source.search(query) as { id: string }[]).map((item) => item.id);

test('excludes archived tasks and archived worktrees', () => {
  const all = ids('a').concat(ids('o'));
  expect(all).not.toContain('task:b');
  expect(all).not.toContain('thread:t2');
});

test('ranks label prefix above word start above detail match', () => {
  expect(ids('fix')[0]).toBe('thread:t1');
  expect(ids('search')[0]).toBe('thread:t1');
  expect(ids('codex')).toEqual(['task:a']);
});

test('requires every token to match', () => {
  expect(ids('fix main')).toEqual([]);
  expect(ids('exec fix')).toEqual(['thread:t1']);
});

test('matches keywords on pages', () => {
  expect(ids('billing')).toEqual(['page:settings:usage']);
});

test('bootstrap leads with Recent work, newest first, then pages', () => {
  const items = source.bootstrap() as { id: string; auxiliaryData: { group: string } }[];
  expect(items.slice(0, 2).map((item) => [item.id, item.auxiliaryData.group])).toEqual([
    ['thread:t1', 'Recent'],
    ['task:a', 'Recent'],
  ]);
  expect(items.filter((item) => item.auxiliaryData.group === 'Recent').length).toBeLessThanOrEqual(RECENT_LIMIT);
  expect(items.some((item) => item.id === 'page:new')).toBe(true);
  expect(source.search('   ')).toEqual(items);
});

test('splitByMatches marks every token occurrence', () => {
  expect(splitByMatches('Fix search fix', ['fix'])).toEqual([
    { text: 'Fix', isMatch: true },
    { text: ' search ', isMatch: false },
    { text: 'fix', isMatch: true },
  ]);
  expect(splitByMatches('abc', [])).toEqual([{ text: 'abc', isMatch: false }]);
  expect(splitByMatches('', ['a'])).toEqual([]);
});

test('formatAge buckets', () => {
  const now = 10 * 24 * 60 * 60_000;
  expect(formatAge(now, now)).toBe('now');
  expect(formatAge(now - 5 * 60_000, now)).toBe('5m');
  expect(formatAge(now - 3 * 3_600_000, now)).toBe('3h');
  expect(formatAge(now - 2 * 86_400_000, now)).toBe('2d');
});
