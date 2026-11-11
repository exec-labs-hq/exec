import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const endSession = vi.fn<() => Promise<void>>();
vi.mock('../../../../platform/tauri/voice.js', () => ({
  cancel: vi.fn(), endSession: () => endSession(), releaseVoiceInput: vi.fn(), retryVoice: vi.fn(), setVoiceMuted: vi.fn(), wake: vi.fn(),
}));
vi.mock('../../../../platform/tauri/state.js', () => ({
  getState: () => Promise.resolve({ state: null, error: null, muted: false }),
}));
vi.mock('../../../../platform/tauri/voice-settings.js', () => ({ voiceSettingsGet: () => Promise.resolve({}) }));
vi.mock('../../../../components/hooks/index.js', () => ({ useCoreEvent: vi.fn() }));

import { useVoiceRuntime, type VoiceRuntime } from '../useVoiceRuntime.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let runtime: VoiceRuntime;
function Probe(): null { runtime = useVoiceRuntime({ onLiveSession: () => undefined }); return null; }
beforeEach(async () => {
  endSession.mockReset();
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => { root.render(<Probe />); });
});
afterEach(async () => { await act(async () => { root.unmount(); }); host.remove(); });

test('a failed hang up is caught and said plainly, and a later success clears it', async () => {
  endSession.mockRejectedValueOnce(new Error('ipc down'));
  await act(async () => { await runtime.actions.end(); });
  expect(runtime.status.error?.message).toBe("Couldn't end the call. Try again.");
  expect(runtime.status.error?.transient).toBe(true);
  expect(runtime.status.sessionState).toBe('idle');
  endSession.mockResolvedValueOnce(undefined);
  await act(async () => { await runtime.actions.end(); });
  expect(runtime.status.error).toBeNull();
});
