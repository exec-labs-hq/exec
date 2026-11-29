import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { useWakeVoiceStart } from '../useWakeVoiceStart.js';
import { setOnboardingActive } from '../../../onboarding/public.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({ handlers: new Map<string, () => void>(), lock: vi.fn() }));
vi.mock('../../../../components/hooks/index.js', () => ({
  useCoreEvent: (name: string, handler: () => void) => { mocks.handlers.set(name, handler); },
}));
vi.mock('../../../../platform/tauri/voice.js', () => ({ lockHandsfree: mocks.lock }));

let host: HTMLDivElement;
let root: Root;
const choose = vi.fn();
function Probe(props: { callLive: boolean; latestBotId: string | null; currentDestination?: { kind: 'project'; repositoryId: string; repositoryName: string } }): null {
  useWakeVoiceStart({ ...props, chooseDestination: choose });
  return null;
}
const mount = (props: { callLive: boolean; latestBotId: string | null; currentDestination?: { kind: 'project'; repositoryId: string; repositoryName: string } }) =>
  act(async () => { root.render(<Probe {...props} />); });
const wake = () => act(async () => { mocks.handlers.get('voice:wake')?.(); });

beforeEach(() => {
  setOnboardingActive(false);
  host = document.createElement('div');
  root = createRoot(host);
  mocks.lock.mockReset().mockResolvedValue(undefined);
  choose.mockReset();
});
afterEach(async () => {
  await act(async () => root.unmount());
  setOnboardingActive(false);
});

test('"Hey Exec" aims the call at the latest bot and starts it hands-free', async () => {
  await mount({ callLive: false, latestBotId: 'bot-9' });
  await wake();
  expect(choose).toHaveBeenCalledWith({ kind: 'tasks', conversationId: 'bot-9' });
  expect(mocks.lock).toHaveBeenCalledOnce();
  // The bot is chosen before the call starts, so the first request is never aimed elsewhere.
  expect(choose.mock.invocationCallOrder[0]!).toBeLessThan(mocks.lock.mock.invocationCallOrder[0]!);
});

test('a wake during a call changes nothing', async () => {
  await mount({ callLive: true, latestBotId: 'bot-9' });
  await wake();
  expect(choose).not.toHaveBeenCalled();
  expect(mocks.lock).not.toHaveBeenCalled();
});

test('with no bot the call still starts, without choosing a destination', async () => {
  await mount({ callLive: false, latestBotId: null });
  await wake();
  expect(choose).not.toHaveBeenCalled();
  expect(mocks.lock).toHaveBeenCalledOnce();
});

test('a refused start reverts any destination change instead of stranding it', async () => {
  mocks.lock.mockRejectedValue(new Error('refused'));
  const prev = { kind: 'project' as const, repositoryId: 'repo-1', repositoryName: 'Exec' };
  await mount({ callLive: false, latestBotId: 'bot-9', currentDestination: prev });
  await expect(wake()).resolves.toBeUndefined();
  expect(choose).toHaveBeenNthCalledWith(1, { kind: 'tasks', conversationId: 'bot-9' });
  expect(choose).toHaveBeenNthCalledWith(2, prev);
});

test('the newest bot and call state are used, not the ones from when the page opened', async () => {
  await mount({ callLive: false, latestBotId: 'old' });
  await mount({ callLive: false, latestBotId: 'new' });
  await wake();
  expect(choose).toHaveBeenCalledWith({ kind: 'tasks', conversationId: 'new' });
});

test('ignores voice:wake while onboarding is active', async () => {
  setOnboardingActive(true);
  await mount({ callLive: false, latestBotId: 'bot-9' });
  await wake();
  expect(choose).not.toHaveBeenCalled();
  expect(mocks.lock).not.toHaveBeenCalled();
});
