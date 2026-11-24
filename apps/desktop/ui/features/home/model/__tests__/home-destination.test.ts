import { describe, expect, test } from 'vitest';
import { latestBot, resolveHomeDestination } from '../home-destination.js';

const bot = (conversationId: string, updatedAt: number, purpose: 'personal' | null = 'personal') =>
  ({ conversationId, updatedAt, purpose });
const base = { repositories: [{ id: 'repo' }], repositoriesLoaded: true, bots: [bot('old', 1), bot('new', 9)], botsLoaded: true, repositoryId: null, botId: null };

describe('resolveHomeDestination', () => {
  test('defaults to the most recently active bot', () => {
    expect(resolveHomeDestination(base)).toEqual({ kind: 'bot', id: 'new' });
  });

  test('keeps an explicit bot while it is listed, and an explicit project while it exists', () => {
    expect(resolveHomeDestination({ ...base, botId: 'old' })).toEqual({ kind: 'bot', id: 'old' });
    expect(resolveHomeDestination({ ...base, repositoryId: 'repo', botId: 'old' })).toEqual({ kind: 'project', id: 'repo' });
  });

  test('falls back to the next latest bot when the chosen bot is archived or deleted', () => {
    expect(resolveHomeDestination({ ...base, botId: 'gone' })).toEqual({ kind: 'bot', id: 'new' });
    expect(resolveHomeDestination({ ...base, bots: [bot('old', 1)], botId: 'new' })).toEqual({ kind: 'bot', id: 'old' });
  });

  test('falls back to a bot when the chosen project was removed', () => {
    expect(resolveHomeDestination({ ...base, repositoryId: 'removed' })).toEqual({ kind: 'bot', id: 'new' });
  });

  test('never selects a chat that is not a bot', () => {
    expect(latestBot([bot('plain', 99, null), bot('mine', 1)])?.conversationId).toBe('mine');
    expect(resolveHomeDestination({ ...base, bots: [bot('plain', 99, null)] })).toEqual({ kind: 'none', reason: 'choose' });
  });

  test('waits for the first bot list before saying there is nothing', () => {
    expect(resolveHomeDestination({ ...base, bots: [], botsLoaded: false })).toEqual({ kind: 'loading' });
  });

  test('waits for the repository list when the bot list returns empty first', () => {
    const projectOnly = { ...base, bots: [], repositories: [], repositoriesLoaded: false };
    expect(resolveHomeDestination(projectOnly)).toEqual({ kind: 'loading' });
    expect(resolveHomeDestination({ ...projectOnly, repositories: base.repositories, repositoriesLoaded: true }))
      .toEqual({ kind: 'none', reason: 'choose' });
  });

  test('asks for a bot or a project when there is neither, or a choice when only projects exist', () => {
    expect(resolveHomeDestination({ ...base, bots: [], repositories: [] })).toEqual({ kind: 'none', reason: 'nothing-yet' });
    expect(resolveHomeDestination({ ...base, bots: [] })).toEqual({ kind: 'none', reason: 'choose' });
  });

  test('breaks an activity tie deterministically', () => {
    expect(latestBot([bot('a', 5), bot('b', 5)])?.conversationId).toBe('b');
  });
});
