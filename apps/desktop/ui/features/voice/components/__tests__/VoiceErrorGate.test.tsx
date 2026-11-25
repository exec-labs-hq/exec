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
const button = (label: string) => [...document.body.querySelectorAll('button')].find(item => item.textContent === label);

test('voice failures project into the toast layer without rendering inline banners', async () => {
  await render();
  expect(host.innerHTML).toBe('');
  expect(document.body.querySelector('[data-exec-toast]')).not.toBeNull();
  await act(async () => button('Open Settings')!.click());
  expect(settings).toHaveBeenCalledOnce(); expect(retry).not.toHaveBeenCalled();
  await render('idle'); expect(document.body.querySelector('[role="alert"]')).toBeNull();
});

test('failed voice retry stays scoped inside the toast and explains the next action', async () => {
  retry.mockRejectedValueOnce(new Error('internal native detail'));
  await render();
  await act(async () => button('Try again')!.click());
  expect(retry).toHaveBeenCalledOnce();
  expect(document.body.textContent).toContain("Voice couldn't reconnect. You can continue using text and try again.");
  expect(document.body.textContent).not.toContain('internal native detail');
  expect(button('Try again')).toBeDefined();
});

test('a failed end projects a toast while the call is live and retry ends the call, not reconnects', async () => {
  const end = vi.fn().mockResolvedValue(undefined);
  await act(async () => root.render(<VoiceErrorGate sessionState="on_call" voiceUnavailable={false} endFailed
    error={{ kind: 'voice_end_failed', message: "Couldn't end the call. Try again.", transient: true }}
    onRetryVoice={retry} onEnd={end} onOpenSettings={settings} />));
  expect(host.innerHTML).toBe('');
  expect(document.body.textContent).toContain("Couldn't end the call. Try again.");
  await act(async () => button('Try again')!.click());
  expect(end).toHaveBeenCalledOnce(); expect(retry).not.toHaveBeenCalled();
});

test('a microphone permission failure while idle projects a toast and opens Permissions', async () => {
  const micError = {
    kind: 'microphone_permission',
    message: 'Microphone access is not granted. Open Permissions to allow it.',
    transient: false,
  };
  await act(async () => root.render(<VoiceErrorGate sessionState="idle" voiceUnavailable={false}
    error={micError} onRetryVoice={retry} onOpenSettings={settings} />));
  expect(host.innerHTML).toBe('');
  expect(document.body.textContent).toContain('Microphone access is not granted. Open Permissions to allow it.');
  await act(async () => button('Open Permissions')?.click());
  expect(settings).toHaveBeenCalledOnce();
  expect(retry).not.toHaveBeenCalled();
  await act(async () => root.render(<VoiceErrorGate sessionState="on_call" voiceUnavailable={false}
    error={micError} onRetryVoice={retry} onOpenSettings={settings} />));
  expect(document.body.querySelector('[role="alert"]')).toBeNull();
});

test('a refused voice start shows the local recovery copy while idle', async () => {
  const message = "Couldn't start voice. Use the voice button to try again.";
  await act(async () => root.render(<VoiceErrorGate sessionState="idle" voiceUnavailable={false}
    error={{ kind: 'voice_start_failed', message, transient: true }}
    onRetryVoice={retry} onOpenSettings={settings} />));
  expect(host.innerHTML).toBe('');
  expect(document.body.querySelector('[role="alert"]')?.textContent).toContain(message);
  expect(button('Try again')).toBeUndefined();
});
