import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, test, vi } from 'vitest';

import { AgentsStepBody } from '../components/AgentsStepBody.js';
import { IDLE, type AgentRow, type Entry } from '../model/agent-setup.js';
import type { AgentSetup } from '../runtime/useAgentSetup.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('../../agents/public.js', () => ({ HarnessIcon: () => null }));

const row = (id: string, phase: AgentRow['phase'], over: Partial<AgentRow> = {}): AgentRow =>
  ({ id, name: id, phase, signInTargetId: 'login', isDefault: false, ...over });
function setup(rows: AgentRow[], entries: Record<string, Entry> = {}, loaded = true, loadFailed = false, satisfied = false): AgentSetup {
  return { rows, loaded, loadFailed, satisfied, failed: loadFailed, busy: (r: AgentRow) => entries[r.id]?.busy ?? null,
    entry: (id: string) => entries[id] ?? IDLE, refresh: vi.fn(), install: vi.fn(), signIn: vi.fn(), test: vi.fn() } as unknown as AgentSetup;
}
let host: HTMLDivElement; let root: ReturnType<typeof createRoot>;
async function show(value: AgentSetup): Promise<void> {
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<AgentsStepBody setup={value} />));
}
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
const button = (name: string): HTMLButtonElement | undefined => [...host.querySelectorAll('button')].find((b) => b.textContent === name);

test('each phase offers the next action, and the default is labelled', async () => {
  const value = setup([row('antigravity_cli', 'install', { isDefault: true }), row('opencode', 'connect'), row('codex', 'ready')]);
  await show(value);
  expect(host.textContent).toContain('Default');
  expect(button('Install')).toBeDefined();
  expect(button('Sign in')).toBeDefined();
  expect(button('Test it')).toBeDefined();
  expect(host.textContent).toContain('Working');
  await act(async () => button('Install')!.click());
  expect(value.install).toHaveBeenCalledWith('antigravity_cli');
  await act(async () => button('Sign in')!.click());
  expect(value.signIn).toHaveBeenCalledWith('opencode', 'login');
  await act(async () => button('Test it')!.click());
  expect(value.test).toHaveBeenCalledWith('opencode');
});

test('a working agent shows its reply time and model, and the Settings note is always there', async () => {
  const check = { ok: true, latencyMs: 1400, modelUsed: 'gemini-3.1-pro-low' } as Entry['check'];
  await show(setup([row('codex', 'ready')], { codex: { busy: null, message: null, check } }, true, false, true));
  expect(host.textContent).toContain('Replied in 1.4 s with gemini-3.1-pro-low.');
  expect(host.textContent).toContain('One working agent is ready.');
  expect(host.textContent).toContain('Settings > Agents');
});

test('shows a clear requirement note when no coding agent is ready yet', async () => {
  await show(setup([row('antigravity_cli', 'install', { isDefault: true })]));
  expect(host.querySelector('[role="note"]')?.textContent).toContain('Configure at least one coding agent to continue.');
  expect(host.textContent).toContain('Settings > Agents');
});

test('an empty inventory explains what happened and can be checked again', async () => {
  const refresh = vi.fn().mockResolvedValue(undefined);
  await show({ ...setup([]), refresh });
  expect(host.textContent).toContain('Exec found no coding agents to set up here.');
  expect(host.querySelector('ul')).toBeNull();
  await act(async () => button('Try again')?.click());
  expect(refresh).toHaveBeenCalledOnce();
});

test('while a test runs its buttons are disabled and the row says so', async () => {
  await show(setup([row('opencode', 'connect')], { opencode: { busy: 'testing', message: null, check: null } }));
  expect(host.textContent).toContain('Sending a test request...');
  expect(button('Test it')!.disabled).toBe(true);
});

test('a failure reason is shown on its row', async () => {
  await show(setup([row('opencode', 'connect')], { opencode: { busy: null, message: 'Sign in to OpenCode first.', check: null } }));
  expect(host.textContent).toContain('Sign in to OpenCode first.');
});

test('surfaces a Toast-only ErrorNotice alongside a calm neutral placeholder when initial agent check fails', async () => {
  const refresh = vi.fn().mockResolvedValue(undefined);
  await show({ ...setup([], {}, true, true), refresh });
  expect(host.textContent).toContain('Coding agents will appear here once checked.');
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(document.body.textContent).toContain("Couldn't check coding agents");
  expect(document.body.textContent).toContain('Check your setup or try again.');
  await act(async () => button('Try again')?.click());
  expect(refresh).toHaveBeenCalledOnce();
});
