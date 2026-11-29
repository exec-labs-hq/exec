import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const agents = vi.hoisted(() => ({
  items: [] as Array<{ harnessId: string; displayName: string; models?: Array<{ id: string; isDefault?: boolean }> }>,
  last: null as { harnessId: string; modelId: string | null } | null,
}));
vi.mock('../../../agents/public.js', () => ({
  DEFAULT_AGENT_ID: 'antigravity_cli',
  useReadyHarnesses: () => ({ items: agents.items, status: 'ready' }),
  readLastChatAgent: () => agents.last,
}));

import { useBotFallbackAgent } from '../useBotFallbackAgent.js';

const claude = { harnessId: 'claude_code', displayName: 'Claude Code', models: [{ id: 'opus', isDefault: true }] };
const agy = {
  harnessId: 'antigravity_cli',
  displayName: 'Antigravity',
  models: [{ id: 'gemini-4-neon-high' }, { id: 'gemini-3.1-pro-low', isDefault: true }],
};

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
function Probe({ firstRun }: { firstRun: boolean }): React.JSX.Element {
  return <output>{JSON.stringify(useBotFallbackAgent({ firstRun }).fallback)}</output>;
}
async function picked(firstRun: boolean): Promise<{ harnessId: string; modelId: string | null } | null> {
  await act(async () => root.render(<Probe firstRun={firstRun} />));
  return JSON.parse(host.textContent ?? 'null') as { harnessId: string; modelId: string | null } | null;
}
beforeEach(() => {
  agents.items = [];
  agents.last = null;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

test('a first run starts on Antigravity and its own default model, even when others are ready first', async () => {
  agents.items = [claude, agy];
  expect(await picked(true)).toEqual({ harnessId: 'antigravity_cli', modelId: 'gemini-3.1-pro-low' });
});

test('a first run ignores a remembered agent: only a returning person has a preference to honour', async () => {
  agents.items = [claude, agy];
  agents.last = { harnessId: 'claude_code', modelId: 'opus' };
  expect(await picked(true)).toEqual({ harnessId: 'antigravity_cli', modelId: 'gemini-3.1-pro-low' });
});

test('outside a first run the agent the person last used still wins over the default', async () => {
  agents.items = [agy, claude];
  agents.last = { harnessId: 'claude_code', modelId: 'opus' };
  expect(await picked(false)).toEqual({ harnessId: 'claude_code', modelId: 'opus' });
});

test('with no history the default is used outside a first run too', async () => {
  agents.items = [claude, agy];
  expect(await picked(false)).toEqual({ harnessId: 'antigravity_cli', modelId: 'gemini-3.1-pro-low' });
});

test('an agent that is not ready is never chosen: the first ready one is used instead', async () => {
  agents.items = [claude];
  expect(await picked(true)).toEqual({ harnessId: 'claude_code', modelId: 'opus' });
});

test('with no ready agent there is nothing to choose', async () => {
  expect(await picked(true)).toBeNull();
});
