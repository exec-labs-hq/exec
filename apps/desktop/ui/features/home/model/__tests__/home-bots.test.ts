import { describe, expect, it } from 'vitest';
import type { TaskSummary } from '../../../../entities/harness/model/tasks.js';
import { homeBotDetail, homeBots } from '../home-bots.js';

const task = (id: string, extra: Partial<TaskSummary> = {}): TaskSummary => ({
  conversationId: id, scopeId: `s-${id}`, title: id, purpose: 'personal', harnessDisplayName: null,
  modelDisplayName: null, state: 'idle', updatedAt: 1, ...extra,
});

describe('homeBots', () => {
  it('keeps live bots only, newest first, with an id tie-break', () => {
    const list = [
      task('b', { updatedAt: 5 }), task('a', { updatedAt: 5 }), task('c', { updatedAt: 9 }),
      task('legacy', { purpose: null, updatedAt: 99 }), task('gone', { archivedAt: 3, updatedAt: 50 }),
    ];
    expect(homeBots(list).map(bot => bot.conversationId)).toEqual(['c', 'a', 'b']);
  });

  it('caps the list and does not reorder its input', () => {
    const list = Array.from({ length: 9 }, (_, index) => task(`t${index}`, { updatedAt: index }));
    const copy = [...list];
    expect(homeBots(list)).toHaveLength(6);
    expect(list).toEqual(copy);
  });
});

describe('homeBotDetail', () => {
  it('prefers live activity, then the engine, then Ready', () => {
    expect(homeBotDetail({ state: 'needs_attention', harnessDisplayName: 'Codex' })).toBe('Needs you');
    expect(homeBotDetail({ state: 'working', harnessDisplayName: 'Codex' })).toBe('Working');
    expect(homeBotDetail({ state: 'idle', harnessDisplayName: 'Codex' })).toBe('Codex');
    expect(homeBotDetail({ state: 'idle', harnessDisplayName: null })).toBe('Ready');
  });
});
