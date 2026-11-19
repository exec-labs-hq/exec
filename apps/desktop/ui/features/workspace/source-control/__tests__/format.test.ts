import { describe, expect, it } from 'vitest';
import {
  authorInitial,
  describeFileStatus,
  formatCheckState,
  formatCommitDate,
  formatMergeableState,
  formatOperationTitle,
  formatReviewDecision,
  sentenceCase,
  splitFilePath,
} from '../model/format.js';

describe('source control sentence-case formatting', () => {
  it('capitalizes only the first letter and normalizes snake_case and kebab-case tokens', () => {
    expect(sentenceCase('CHANGES_REQUESTED')).toBe('Changes requested');
    expect(sentenceCase('ACTION_REQUIRED')).toBe('Action required');
    expect(sentenceCase('in-progress')).toBe('In progress');
    expect(sentenceCase('   ')).toBe('');
  });

  it('splits nested paths cleanly while keeping root files directory-free', () => {
    expect(splitFilePath('index.ts')).toEqual({ name: 'index.ts', directory: '' });
    expect(splitFilePath('apps/desktop/ui/main.tsx')).toEqual({
      name: 'main.tsx',
      directory: 'apps/desktop/ui',
    });
  });

  it('maps Git workspace file statuses to distinct badges for staged, unstaged, untracked, and conflicted files', () => {
    expect(
      describeFileStatus(
        { path: 'conflict.ts', indexStatus: 'U', worktreeStatus: 'U', additions: 0, deletions: 0 },
        false,
        true,
      ),
    ).toMatchObject({ code: 'U', label: 'Conflicted' });

    expect(
      describeFileStatus(
        { path: 'new.ts', indexStatus: '?', worktreeStatus: '?', additions: 5, deletions: 0 },
        false,
        false,
      ),
    ).toMatchObject({ code: 'U', label: 'Untracked' });

    expect(
      describeFileStatus(
        { path: 'added.ts', indexStatus: 'A', worktreeStatus: ' ', additions: 8, deletions: 0 },
        true,
        false,
      ),
    ).toMatchObject({ code: 'A', label: 'Added' });

    expect(
      describeFileStatus(
        { path: 'removed.ts', indexStatus: ' ', worktreeStatus: 'D', additions: 0, deletions: 4 },
        false,
        false,
      ),
    ).toMatchObject({ code: 'D', label: 'Deleted' });

    expect(
      describeFileStatus(
        { path: 'renamed.ts', previousPath: 'old.ts', indexStatus: 'R', worktreeStatus: ' ', additions: 1, deletions: 1 },
        true,
        false,
      ),
    ).toMatchObject({ code: 'R', label: 'Renamed' });
  });

  it('formats active Git operations, review decisions, mergeability, and CI checks in natural sentence case', () => {
    expect(formatOperationTitle('rebase')).toBe('Rebase in progress');
    expect(formatOperationTitle('cherry-pick')).toBe('Cherry-pick in progress');
    expect(formatReviewDecision('REVIEW_REQUIRED')).toBe('Review required');
    expect(formatReviewDecision('CHANGES_REQUESTED')).toBe('Changes requested');
    expect(formatReviewDecision('')).toBe('Awaiting review');
    expect(formatMergeableState('MERGEABLE')).toBe('Ready to merge');
    expect(formatMergeableState('CONFLICTING')).toBe('Has conflicts');
    expect(formatCheckState('SUCCESS')).toEqual({ label: 'Passed', tone: 'success' });
    expect(formatCheckState('ACTION_REQUIRED')).toEqual({ label: 'Action required', tone: 'danger' });
    expect(formatCheckState('IN_PROGRESS')).toEqual({ label: 'In progress', tone: 'active' });
  });

  it('formats commit dates as human month-day labels and extracts author monograms', () => {
    expect(formatCommitDate('2026-11-19T14:35:00Z', 2026)).toBe('Nov 19');
    expect(formatCommitDate('2026-03-04', 2026)).toBe('Mar 4');
    expect(formatCommitDate('2025-12-28T09:00:00Z', 2026)).toBe('Dec 28, 2025');
    expect(authorInitial('Maya Lin')).toBe('M');
    expect(authorInitial('  alex  ')).toBe('A');
    expect(authorInitial('')).toBe('?');
  });
});
