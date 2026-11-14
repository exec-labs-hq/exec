import { describe, expect, it } from 'vitest';

import type { SessionRow } from '../../../../orchestration/model/sessions.js';
import {
  agentName,
  cleanSessionTitle,
  formatDiffCount,
  formatSessionTimestamp,
  isTemporaryRsiWorktree,
  popoverItems,
} from '../worktree-activity.js';

function session(id: string, over: Partial<SessionRow> = {}): SessionRow {
  return {
    id,
    conversationId: `conversation-${id}`,
    terminalSlotId: null,
    harnessId: 'codex',
    title: 'Fix the date parser',
    roleLabel: 'Chat',
    isolation: 'shared',
    statusState: 'idle',
    statusLabel: 'Idle',
    updatedAtMs: 1_762_000_000_000,
    ...over,
  };
}

describe('popoverItems', () => {
  it('never invents a session', () => {
    expect(popoverItems([])).toEqual([]);
  });

  it('shows the truncated chat on line 1, relative timestamp on line 2, and status token without redundant role or agent text', () => {
    const nowMs = 1_762_000_300_000;
    const [item] = popoverItems(
      [session('a', { roleLabel: 'Investigator', harnessId: 'opencode', updatedAtMs: 1_762_000_000_000 })],
      nowMs,
    );
    expect(item).toMatchObject({
      title: 'Fix the date parser',
      timestamp: '5m ago',
      statusLabel: 'Idle',
    });
    expect(item?.timestamp).not.toContain('Investigator');
    expect(item?.timestamp).not.toContain('OpenCode');
  });

  it('strips Attached 1 file: Pasted text.txt boilerplate and truncates long chat titles', () => {
    const nowMs = 1_762_000_030_000;
    const [item] = popoverItems(
      [
        session('b', {
          title: 'Attached 1 file:\nPasted text.txt\n\nInvestigate why the sidebar popover repeated the role and harness name',
          isolation: 'worktree',
          statusState: 'working',
          statusLabel: 'Working',
          updatedAtMs: 1_762_000_000_000,
        }),
      ],
      nowMs,
    );
    expect(item?.title).toBe('Investigate why the sidebar popover repeated…');
    expect(item?.timestamp).toBe('Just now');
    expect(item?.tone).toBe('active');
  });
});

describe('cleanSessionTitle and formatSessionTimestamp', () => {
  it('cleans inline pasted text and formats hours and days', () => {
    expect(
      cleanSessionTitle('Attached 1 file:\nPasted text.txt:\nRefactor the session list layout'),
    ).toBe('Refactor the session list layout');
    expect(cleanSessionTitle('Attached 1 file: Pasted text.txt')).toBe('New chat');

    const nowMs = 1_762_100_000_000;
    expect(formatSessionTimestamp(nowMs - 2 * 3600 * 1000, nowMs)).toBe('2h ago');
    expect(formatSessionTimestamp(nowMs - 3 * 86400 * 1000, nowMs)).toBe('3d ago');
  });
});

describe('isTemporaryRsiWorktree', () => {
  it('recognizes temporary child worktrees and nothing else', () => {
    expect(isTemporaryRsiWorktree('/repo/.rsi/run-1/a')).toBe(true);
    expect(isTemporaryRsiWorktree('/repo/.rsi')).toBe(true);
    expect(isTemporaryRsiWorktree('/repo/worktrees/rsi-notes')).toBe(false);
    expect(isTemporaryRsiWorktree('/repo/.rsiX/a')).toBe(false);
  });
});

describe('formatDiffCount', () => {
  it('formats small line numbers verbatim', () => {
    expect(formatDiffCount(0)).toBe('0');
    expect(formatDiffCount(1)).toBe('1');
    expect(formatDiffCount(42)).toBe('42');
    expect(formatDiffCount(999)).toBe('999');
  });

  it('formats thousands with k notation', () => {
    expect(formatDiffCount(1000)).toBe('1k');
    expect(formatDiffCount(1200)).toBe('1.2k');
    expect(formatDiffCount(2000)).toBe('2k');
    expect(formatDiffCount(10000)).toBe('10k');
    expect(formatDiffCount(52000)).toBe('52k');
    expect(formatDiffCount(100000)).toBe('100k');
  });

  it('formats millions with m notation', () => {
    expect(formatDiffCount(1000000)).toBe('1m');
    expect(formatDiffCount(1500000)).toBe('1.5m');
  });
});

describe('agentName', () => {
  it('maps all managed and curated terminal harnesses to human-readable labels', () => {
    expect(agentName('omp')).toBe('OMP');
    expect(agentName('muse_code')).toBe('Muse Code');
    expect(agentName('antigravity_cli')).toBe('Antigravity');
    expect(agentName('terminal:curated:prime_agent')).toBe('Prime Agent');
    expect(agentName('terminal:curated:droid')).toBe('Droid');
    expect(agentName('terminal:curated:mistral_vibe')).toBe('Mistral Vibe');
  });
});
