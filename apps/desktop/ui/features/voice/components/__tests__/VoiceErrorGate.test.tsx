import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { VoiceErrorGate } from '../VoiceErrorGate.js';

let host: HTMLDivElement;
let root: Root;
const retry = vi.fn().mockResolvedValue(undefined);
const settings = vi.fn();
beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.clearAllMocks(); });
async function render(sessionState: 'error' | 'idle' = 'error', fix = true) {
  await act(async () => root.render(<VoiceErrorGate sessionState={sessionState} voiceUnavailable
    error={{ message: "Voice isn't available right now. You can keep using text.", fix_deeplink: fix ? 'perms' : undefined } as never}
    onRetryVoice={retry} onOpenSettings={settings} />));
}
const button = (label: string) => [...host.querySelectorAll('button')].find(item => item.textContent === label);
test('voice failures share the opaque recovery surface with only supplied actions', async () => {
  await render();
  expect(host.querySelector('[data-error-notice]')?.classList.contains('bg-card')).toBe(true);
  await act(async () => button('Open Settings')!.click());
  expect(settings).toHaveBeenCalledOnce(); expect(retry).not.toHaveBeenCalled();
  await render('idle'); expect(host.querySelector('[role="alert"]')).toBeNull();
});
test('rejected voice retry stays scoped and explains the next action', async () => {
  retry.mockRejectedValueOnce(new Error('internal native detail'));
  await render();
  await act(async () => button('Try again')!.click());
  expect(retry).toHaveBeenCalledOnce();
  expect(host.textContent).toContain("Voice couldn't reconnect. You can continue using text and try again.");
  expect(host.textContent).not.toContain('internal native detail');
  expect(button('Try again')).toBeDefined();
});
test('a failed end stays visible while the call is live and retry ends the call, not reconnects', async () => {
  const end = vi.fn().mockResolvedValue(undefined);
  await act(async () => root.render(<VoiceErrorGate sessionState="on_call" voiceUnavailable={false} endFailed
    error={{ kind: 'voice_end_failed', message: "Couldn't end the call. Try again.", transient: true }}
    onRetryVoice={retry} onEnd={end} onOpenSettings={settings} />));
  expect(host.textContent).toContain("Couldn't end the call. Try again.");
  await act(async () => button('Try again')!.click());
  expect(end).toHaveBeenCalledOnce(); expect(retry).not.toHaveBeenCalled();
});
test('a microphone permission failure while idle shows its message and opens Permissions', async () => {
  const micError = {
    kind: 'microphone_permission',
    message: 'Microphone access is not granted. Open Permissions to allow it.',
    transient: false,
  };
  await act(async () => root.render(<VoiceErrorGate sessionState="idle" voiceUnavailable={false}
    error={micError} onRetryVoice={retry} onOpenSettings={settings} />));
  expect(host.textContent).toContain('Microphone access is not granted. Open Permissions to allow it.');
  await act(async () => button('Open Permissions')?.click());
  expect(settings).toHaveBeenCalledOnce();
  expect(retry).not.toHaveBeenCalled();
  await act(async () => root.render(<VoiceErrorGate sessionState="on_call" voiceUnavailable={false}
    error={micError} onRetryVoice={retry} onOpenSettings={settings} />));
  expect(host.querySelector('[role="alert"]')).toBeNull();
});
