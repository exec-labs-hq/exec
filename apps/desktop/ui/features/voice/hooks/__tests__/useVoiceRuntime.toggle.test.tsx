import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const wake = vi.fn<(mode: string) => Promise<void>>();
const endSession = vi.fn<() => Promise<void>>();
const handlers = new Map<string, (payload: unknown) => void>();
vi.mock('../../../../platform/tauri/voice.js', () => ({
  cancel: vi.fn(), endSession: () => endSession(), releaseVoiceInput: vi.fn(), retryVoice: vi.fn(), setVoiceMuted: vi.fn(), wake: (mode: string) => wake(mode),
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
