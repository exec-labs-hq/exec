import { expect, test } from 'vitest';

import type { HarnessInventoryItem } from '../../../../../../packages/core/src/harness-host/protocol.js';
import { DEFAULT_AGENT_ID } from '../../agents/public.js';
import { installFailure, liveBusy, SETUP_AGENT_IDS, setupRows, setupSatisfied, type AgentRow } from '../model/agent-setup.js';

const item = (harnessId: string, over: Partial<HarnessInventoryItem> = {}): HarnessInventoryItem => ({
  harnessId, displayName: harnessId, detected: true, enabled: false, readiness: 'needs_sign_in',
  configuration: [{ id: 'login', kind: 'sign_in' }], ...over,
} as unknown as HarnessInventoryItem);

test('setup offers exactly four agents and the default is first', () => {
  expect([...SETUP_AGENT_IDS]).toEqual(['antigravity_cli', 'opencode', 'claude_code', 'codex']);
  expect(SETUP_AGENT_IDS[0]).toBe(DEFAULT_AGENT_ID);
});

test('rows follow the offered order, hide other agents, and mark the default', () => {
  const rows = setupRows([item('codex'), item('pi'), item('antigravity_cli')]);
  expect(rows.map((row) => row.id)).toEqual(['antigravity_cli', 'codex']);
  expect(rows[0]!.isDefault).toBe(true);
  expect(rows[1]!.isDefault).toBe(false);
});

test('phase is install, connect or ready from what the inventory says', () => {
  const rows = setupRows([
    item('antigravity_cli', { detected: false }),
    item('opencode'),
    item('claude_code', { enabled: true, readiness: 'ready' }),
    item('codex', { enabled: false, readiness: 'ready' }),
  ]);
  expect(rows.map((row) => row.phase)).toEqual(['install', 'connect', 'ready', 'connect']);
  expect(rows[1]!.signInTargetId).toBe('login');
});

test('setup requires a working agent, even when the offered list is empty', () => {
  const [a, b] = setupRows([item('antigravity_cli'), item('opencode', { enabled: true, readiness: 'ready' })]);
  expect(setupSatisfied([a!])).toBe(false);
  expect(setupSatisfied([a!, b!])).toBe(true);
  expect(setupSatisfied([])).toBe(false);
  expect(setupSatisfied([], [item('pi', { enabled: true, readiness: 'ready' })])).toBe(true);
});

test('an install that finished is no longer shown as installing', () => {
  const row = (phase: AgentRow['phase']): AgentRow => ({ id: 'x', name: 'x', phase, signInTargetId: null, isDefault: false });
  const waiting = { busy: 'waiting', message: null, check: null } as const;
  expect(liveBusy(row('install'), waiting)).toBe('waiting');
  expect(liveBusy(row('connect'), waiting)).toBeNull();
});

test('install failures use product copy, including non-retryable missing npm and unavailable cases', () => {
  expect(installFailure({ code: 'harness_install_terminal_denied' })).toMatch(/Automation/);
  expect(installFailure({ code: 'harness_install_npm_missing' })).toBe(
    'Install Node.js first so npm is available, then install this coding agent.',
  );
  expect(installFailure({ code: 'harness_install_unavailable' })).toBe(
    "Automatic install isn't available for this coding agent on this Mac.",
  );
  expect(installFailure({ code: 'harness_install_unavailable' })).not.toContain('Try again');
  expect(installFailure(new Error('boom'))).toBe('Could not start the install. Try again.');
});
