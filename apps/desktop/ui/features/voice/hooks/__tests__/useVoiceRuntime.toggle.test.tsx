import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const wake = vi.fn<(mode: string) => Promise<void>>();
const endSession = vi.fn<() => Promise<void>>();
const cancel = vi.fn<() => Promise<void>>();
const handlers = new Map<string, (payload: unknown) => void>();
vi.mock('../../../../platform/tauri/voice.js', () => ({
  cancel: () => cancel(), endSession: () => endSession(), releaseVoiceInput: vi.fn(), retryVoice: vi.fn(), setVoiceMuted: vi.fn(), wake: (mode: string) => wake(mode),
}));
vi.mock('../../../../platform/tauri/state.js', () => ({
  getState: () => Promise.resolve({ state: null, error: null, muted: false }),
}));
vi.mock('../../../../platform/tauri/voice-settings.js', () => ({ voiceSettingsGet: () => Promise.resolve({}) }));
vi.mock('../../../../components/hooks/index.js', () => ({
  useCoreEvent: (name: string, handler: (payload: unknown) => void) => { handlers.set(name, handler); },
}));

import { useVoiceRuntime, type VoiceRuntime } from '../useVoiceRuntime.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let runtime: VoiceRuntime;
function Probe(): null { runtime = useVoiceRuntime({ onLiveSession: () => undefined }); return null; }
beforeEach(async () => {
  wake.mockReset().mockResolvedValue(undefined);
  endSession.mockReset().mockResolvedValue(undefined);
  cancel.mockReset().mockResolvedValue(undefined);
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => { root.render(<Probe />); });
});
afterEach(async () => { await act(async () => { root.unmount(); }); host.remove(); });

test('toggle starts a hands-free call when idle and hangs up once the call is live', async () => {
  expect(runtime.status.live).toBe(false);
  await act(async () => { await runtime.actions.toggle(); });
  expect(wake).toHaveBeenCalledWith('hands_free');
  expect(endSession).not.toHaveBeenCalled();

  await act(async () => { handlers.get('state:changed')?.({ state: 'on_call', session_id: 's1' }); });
  expect(runtime.status.live).toBe(true);
  await act(async () => { await runtime.actions.toggle(); });
  expect(endSession).toHaveBeenCalledOnce();
});

test('the launcher start never cancels or hangs up a non-idle session', async () => {
  // The launcher is an admission action, unlike the title bar toggle.
  const startFromLauncher = () => runtime.actions.start();
  await act(async () => { await startFromLauncher(); });
  expect(wake).toHaveBeenCalledTimes(1);
  for (const state of ['on_call', 'background', 'error']) {
    await act(async () => { handlers.get('state:changed')?.({ state, session_id: 's1' }); });
    await act(async () => { await startFromLauncher(); });
  }
  expect(wake).toHaveBeenCalledTimes(1);
  expect(endSession).not.toHaveBeenCalled();
  expect(cancel).not.toHaveBeenCalled();
});

test('concurrent launcher starts share one pending wake', async () => {
  let finish = (): void => undefined;
  wake.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
  let first: Promise<boolean>;
  await act(async () => { first = runtime.actions.start(); await runtime.actions.start(); });
  expect(wake).toHaveBeenCalledTimes(1);
  await act(async () => { finish(); await first; });
});

test('granting microphone permission clears a sticky microphone permission error and start reports admission', async () => {
  await act(async () => {
    handlers.get('error')?.({
      kind: 'microphone_permission',
      message: 'Microphone access is not granted. Open Permissions to allow it.',
      transient: false,
    });
  });
  expect(runtime.status.error?.kind).toBe('microphone_permission');
  await act(async () => { handlers.get('perms:changed')?.({ microphone: 'granted' }); });
  expect(runtime.status.error).toBeNull();
  let started: unknown;
  await act(async () => { started = await runtime.actions.start(); });
  expect(started).toBe(true);
});
