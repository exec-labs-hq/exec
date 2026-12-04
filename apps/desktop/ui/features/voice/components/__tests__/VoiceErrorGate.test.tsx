import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
const dictationAct = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('../../../../platform/tauri/dictation.js', () => ({ dictationAct }));
import { resolvePillCallError } from '../../model/voice-error-copy.js';
import { VoiceCallPill } from '../VoiceCallPill.js';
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

test('screen_context_failed surfaces during live call states without offering onRetryVoice', async () => {
  for (const state of ['on_call', 'ptt_capture', 'handsfree_locked', 'thinking', 'speaking', 'idle'] as const) {
    await act(async () => root.render(<VoiceErrorGate sessionState={state} voiceUnavailable={false}
      error={{ kind: 'screen_context_failed', message: "Exec couldn't share your screen. Try again.", transient: true }}
      onRetryVoice={retry} onOpenSettings={settings} />));
    expect(document.body.querySelector('[data-exec-toast]')?.textContent).toContain("Exec couldn't share your screen. Try again.");
    expect(button('Try again')).toBeUndefined();
  }
  await act(async () => root.render(<VoiceErrorGate sessionState="on_call" voiceUnavailable={false}
    error={{ kind: 'screen_context_failed', message: 'Allow Screen Recording in Permissions.', fix_deeplink: 'perms', transient: false }}
    onRetryVoice={retry} onOpenSettings={settings} />));
  expect(button('Try again')).toBeUndefined();
  await act(async () => button('Open Permissions')?.click());
  expect(settings).toHaveBeenCalledOnce();
  expect(retry).not.toHaveBeenCalled();
});

test('dictation_copy_failed offers clipboard retry and dictation_failed only toasts when fix_deeplink is set', async () => {
  await act(async () => root.render(<VoiceErrorGate sessionState="on_call" voiceUnavailable={false}
    error={{ kind: 'dictation_copy_failed', message: "Exec couldn't copy that. Try again.", transient: true }}
    onRetryVoice={retry} onOpenSettings={settings} />));
  expect(document.body.textContent).toContain('Dictation needs attention');
  await act(async () => button('Try again')?.click());
  expect(dictationAct).toHaveBeenCalledExactlyOnceWith('copy');
  expect(retry).not.toHaveBeenCalled();

  for (const state of ['idle', 'error', 'on_call'] as const) {
    await act(async () => root.render(<VoiceErrorGate sessionState={state} voiceUnavailable={false}
      error={{ kind: 'dictation_failed', message: 'Dictation took too long. Try again.', transient: true }}
      onRetryVoice={retry} onOpenSettings={settings} />));
    expect(document.body.querySelector('[data-exec-toast]')).toBeNull();
  }

  await act(async () => root.render(<VoiceErrorGate sessionState="idle" voiceUnavailable={false}
    error={{ kind: 'dictation_failed', message: "Exec couldn't use your microphone. Check it in Settings, then try again.", fix_deeplink: 'perms', transient: true }}
    onRetryVoice={retry} onOpenSettings={settings} />));
  expect(button('Try again')).toBeUndefined();
  await act(async () => button('Open Permissions')?.click());
  expect(settings).toHaveBeenCalledOnce();
});

test('a refused dictation key offers the OpenRouter key, not permissions', async () => {
  const openKey = vi.fn();
  await act(async () => root.render(<VoiceErrorGate sessionState="idle" voiceUnavailable={false}
    error={{ kind: 'dictation_failed', message: 'Your API key was not accepted. Check it in Settings, then try again.', fix_deeplink: 'openrouter-key', transient: true }}
    onRetryVoice={retry} onOpenSettings={settings} onOpenOpenRouterKey={openKey} />));
  expect(document.body.textContent).toContain('Check your OpenRouter key');
  expect(button('Open Permissions')).toBeUndefined();
  await act(async () => button('Open API keys')?.click());
  expect(openKey).toHaveBeenCalledOnce();
  expect(settings).not.toHaveBeenCalled();
});

test('dictation settings sync shows advice without a permissions or voice action', async () => {
  await act(async () => root.render(<VoiceErrorGate sessionState="idle" voiceUnavailable={false}
    error={{ kind: 'dictation_settings_syncing', message: 'Exec is updating your dictation settings. Try again in a moment.', transient: true }}
    onRetryVoice={retry} onOpenSettings={settings} />));
  expect(document.body.querySelector('[data-exec-toast]')?.textContent).toContain('Try again in a moment.');
  expect(button('Open Permissions')).toBeUndefined();
  expect(button('Try again')).toBeUndefined();
});

test('pending dictation sync can appear in the companion without a voice retry', async () => {
  const error = { kind: 'dictation_settings_syncing', message: 'Exec is updating your dictation settings. Try again in a moment.', transient: true };
  const companion = resolvePillCallError(error, 'idle', false);
  expect(companion).toMatchObject(error);
  await act(async () => root.render(<VoiceCallPill state="error" muted={false} destinationLabel="Tasks" movesWindow
    callError={companion!.message} errorKind={companion!.kind}
    onMuteChange={vi.fn()} onEnd={vi.fn()} onRetryVoice={retry} />));
  expect(host.textContent).toContain('Dictation is getting ready');
  expect(host.textContent).toContain('Try the dictation shortcut again shortly');
  expect(host.querySelector('[aria-label="Dismiss"]')).not.toBeNull();
  expect(button('Try again')).toBeUndefined();
});
