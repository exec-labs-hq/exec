import { afterEach, expect, expectTypeOf, test, vi } from 'vitest';
import type {
  AgentSessionCatalogPage,
  AgentSessionContinueOutcome,
  AgentSessionReason,
  AgentSessionResumeOutcome,
  AgentSessionStatus,
  AgentSessionSummary,
  IntegrationCoverage,
  IntegrationCoverageState,
} from '../../../../entities/agent-session/model/contracts.js';
import {
  agentSessionCatalogPage as platformCatalogPage,
  agentSessionCatalogRefresh as platformCatalogRefresh,
  agentSessionContinue as platformContinue,
  agentSessionResume as platformResume,
} from '../agent-sessions.js';

const mocks = vi.hoisted(() => ({ invokeFinite: vi.fn() }));

vi.mock('../../client.js', () => ({ invokeFinite: mocks.invokeFinite }));

afterEach(() => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  vi.clearAllMocks();
  vi.resetModules();
});

test('browser preview preserves empty pages and unavailable session actions', async () => {
  const api = await import('../agent-sessions.js');

  await expect(api.agentSessionCatalogPage('repository_1', null)).resolves.toEqual({
    repositoryId: 'repository_1',
    generation: 0,
    status: 'empty',
    rows: [],
    coverage: [],
    nextCursor: null,
    updatedAt: null,
    reason: null,
    total: 0,
  });
  await expect(api.agentSessionCatalogRefresh('repository_1', 'thread_1')).resolves.toEqual({
    repositoryId: 'repository_1',
    generation: 0,
    status: 'empty',
    rows: [],
    coverage: [],
    nextCursor: null,
    updatedAt: null,
    reason: null,
    total: 0,
  });
  await expect(api.agentSessionResume('repository_1', 'session_1', 'thread_1')).rejects.toThrow(
    'Agent sessions are unavailable in the browser preview.',
  );
  await expect(api.agentSessionContinue('repository_1', 'session_1', 'codex', 'thread_1')).rejects.toThrow(
    'Agent sessions are unavailable in the browser preview.',
  );
  await expect(api.agentSessionGetSourcePath('repository_1', 'session_1', 'thread_1')).resolves.toEqual({
    sessionId: 'session_1',
    title: 'Session',
    providerId: null,
    sourcePath: null,
    recordedCwd: null,
    continuationPrompt: 'Continue work from prior session session_1.',
  });
  expect(mocks.invokeFinite).not.toHaveBeenCalled();
});

test('native calls preserve command literals and snake_case payloads', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  mocks.invokeFinite.mockResolvedValue({});
  const api = await import('../agent-sessions.js');

  await api.agentSessionCatalogPage('repository_1', null, 50);
  await api.agentSessionCatalogRefresh('repository_1', 'thread_1', 50);
  await api.agentSessionResume('repository_1', 'session_1', 'thread_1');
  await api.agentSessionContinue('repository_1', 'session_1', 'codex', 'thread_1');
  await api.agentSessionGetSourcePath('repository_1', 'session_1', 'thread_1');

  expect(mocks.invokeFinite.mock.calls).toEqual([
    ['agent_session_catalog_page', { repository_id: 'repository_1', cursor: null, limit: 50 }],
    ['agent_session_catalog_refresh', { repository_id: 'repository_1', thread_id: 'thread_1', limit: 50 }],
    ['agent_session_resume', { repository_id: 'repository_1', session_id: 'session_1', thread_id: 'thread_1' }],
    ['agent_session_continue', {
      repository_id: 'repository_1',
      session_id: 'session_1',
      destination_agent_id: 'codex',
      thread_id: 'thread_1',
    }],
    ['agent_session_get_source_path', {
      repository_id: 'repository_1',
      session_id: 'session_1',
      thread_id: 'thread_1',
    }],
  ]);
});

test('typed agent-session client retains final entity contracts', () => {
  expectTypeOf<Awaited<ReturnType<typeof platformCatalogPage>>>().toEqualTypeOf<AgentSessionCatalogPage>();
  expectTypeOf<Awaited<ReturnType<typeof platformCatalogRefresh>>>().toEqualTypeOf<AgentSessionCatalogPage>();
  expectTypeOf<Awaited<ReturnType<typeof platformContinue>>>().toEqualTypeOf<AgentSessionContinueOutcome>();
  expectTypeOf<Awaited<ReturnType<typeof platformResume>>>().toEqualTypeOf<AgentSessionResumeOutcome>();
  expectTypeOf<AgentSessionCatalogPage['status']>().toEqualTypeOf<AgentSessionStatus>();
  expectTypeOf<AgentSessionCatalogPage['rows'][number]>().toEqualTypeOf<AgentSessionSummary>();
  expectTypeOf<AgentSessionCatalogPage['coverage'][number]>().toEqualTypeOf<IntegrationCoverage>();
  expectTypeOf<IntegrationCoverage['state']>().toEqualTypeOf<IntegrationCoverageState>();
  expectTypeOf<AgentSessionSummary['resumeReason']>().toEqualTypeOf<AgentSessionReason | null>();
});
