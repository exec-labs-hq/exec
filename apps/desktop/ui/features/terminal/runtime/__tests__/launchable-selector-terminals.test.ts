import { expect, test } from 'vitest';
import type { TerminalAgentCatalogItem } from '../../../../platform/tauri/terminal/catalog.js';
import { launchableSelectorTerminals } from '../useTerminalAgentCatalog.js';

const item = (id: string, order: number, over: Partial<TerminalAgentCatalogItem> = {}): TerminalAgentCatalogItem => ({
  id, experience: 'terminal', source: 'curated', displayName: id, description: '', icon: id, order, enabled: true,
  readiness: 'ready', reason: null, version: null, installationUrl: null, acceptsLaunchPrompt: false,
  canWriteLessons: false,
  terminal: { startsAs: id, found: true, location: id, program: null, launchArgs: [], probeArgs: [], editable: false },
  ...over,
});

test('a selector lists each managed agent\'s terminal view first, then terminal-only agents, ready ones only', () => {
  const managed = [item('terminal:managed:pi', 2), item('terminal:managed:codex', 1), item('terminal:managed:hermes', 3, { readiness: 'not_installed' })];
  const items = [item('terminal:curated:prime_agent', 10), item('terminal:curated:droid', 20, { enabled: false })];
  expect(launchableSelectorTerminals({ items, managed }).map((agent) => agent.id)).toEqual([
    'terminal:managed:codex', 'terminal:managed:pi', 'terminal:curated:prime_agent',
  ]);
});

test('with no managed terminal views the list is the terminal agents alone', () => {
  expect(launchableSelectorTerminals({ items: [item('terminal:curated:droid', 20)], managed: [] }).map((agent) => agent.id))
    .toEqual(['terminal:curated:droid']);
});
