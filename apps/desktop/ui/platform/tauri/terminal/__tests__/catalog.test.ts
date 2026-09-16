import { afterEach, expect, test, vi } from 'vitest';
import type { TerminalAgentDraft } from '../catalog.js';

const mocks = vi.hoisted(() => ({
  invokeFinite: vi.fn(),
  listen: vi.fn(),
}));

vi.mock('../../client.js', () => ({ invokeFinite: mocks.invokeFinite }));
vi.mock('@tauri-apps/api/event', () => ({ listen: mocks.listen }));

const DRAFT: TerminalAgentDraft = {
  label: 'My agent',
  description: 'A custom agent',
  program: 'agent-bin',
  launchArgs: ['--run'],
  probeArgs: ['--version'],
  enabled: true,
};

afterEach(() => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.resetModules();
});

test('browser preview retains terminal catalog defaults without native calls', async () => {
  const catalog = await import('../catalog.js');

  await expect(catalog.getTerminalAgentCatalog()).resolves.toEqual({ revision: 0, items: [] });
  await expect(catalog.refreshTerminalAgents()).resolves.toBeUndefined();
  await expect(catalog.testTerminalAgentDraft(DRAFT)).resolves.toEqual({
    verified: true,
    version: null,
    reason: null,
  });
  await expect(catalog.saveTerminalAgent(DRAFT)).resolves.toBe('terminal:custom:mock');
  await expect(catalog.removeTerminalAgent('terminal:custom:1')).resolves.toBeUndefined();
  await expect(catalog.setTerminalAgentEnabled('terminal:custom:1', false)).resolves.toBeUndefined();
  await expect(catalog.setTerminalAgentExecutable('terminal:curated:code', null)).resolves.toBeUndefined();
  expect(await catalog.onTerminalAgentsChanged(vi.fn())).toBeTypeOf('function');
  expect(mocks.invokeFinite).not.toHaveBeenCalled();
  expect(mocks.listen).not.toHaveBeenCalled();
});

test('native catalog calls retain their exact arguments and invalidation teardown', async () => {
  Reflect.set(window, '__TAURI_INTERNALS__', {});
  const current = { revision: 3, items: [] };
  const verification = { verified: true, version: '1.2.3', reason: null };
  mocks.invokeFinite
    .mockResolvedValueOnce(current)
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce(verification)
    .mockResolvedValueOnce('terminal:custom:1')
    .mockResolvedValue(undefined);
  const unlisten = vi.fn();
  const handler = vi.fn();
  let listener: ((event: { payload: number }) => void) | undefined;
  mocks.listen.mockImplementation((_event, next) => {
    listener = next as typeof listener;
    return Promise.resolve(unlisten);
  });
  const catalog = await import('../catalog.js');

  await expect(catalog.getTerminalAgentCatalog()).resolves.toBe(current);
  await catalog.refreshTerminalAgents();
  await expect(catalog.testTerminalAgentDraft(DRAFT)).resolves.toBe(verification);
  await expect(catalog.saveTerminalAgent(DRAFT, 'terminal:custom:1')).resolves.toBe('terminal:custom:1');
  await expect(catalog.saveTerminalAgent(DRAFT)).resolves.toBeUndefined();
  await catalog.removeTerminalAgent('terminal:custom:1');
  await catalog.setTerminalAgentEnabled('terminal:custom:1', false);
  await catalog.setTerminalAgentExecutable('terminal:curated:code', null);
  await expect(catalog.onTerminalAgentsChanged(handler)).resolves.toBe(unlisten);
  listener!({ payload: 4 });

  expect(mocks.invokeFinite.mock.calls).toEqual([
    ['terminal_agent_catalog', {}],
    ['terminal_agent_refresh', {}],
    ['terminal_agent_test_draft', { draft: DRAFT }],
    ['terminal_agent_save', { agent_id: 'terminal:custom:1', draft: DRAFT }],
    ['terminal_agent_save', { agent_id: null, draft: DRAFT }],
    ['terminal_agent_remove', { agent_id: 'terminal:custom:1' }],
    ['terminal_agent_set_enabled', { agent_id: 'terminal:custom:1', enabled: false }],
    ['terminal_agent_set_executable', { agent_id: 'terminal:curated:code', path: null }],
  ]);
  expect(mocks.listen).toHaveBeenCalledWith('terminal-agents-changed', expect.any(Function));
  expect(handler).toHaveBeenCalledWith(4);
});
