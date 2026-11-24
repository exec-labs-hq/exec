import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { VoiceCallPill } from '../VoiceCallPill.js';
import { VoiceStatusMark } from '../VoiceStatusMark.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('../../../../platform/tauri/voice-settings.js', async (load) => ({
  ...(await load<object>()),
  savedTalkKeys: () => 'right_option',
}));

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => { root.unmount(); }); host.remove(); });

const none = { handsFree: false, unheard: false };
const common = { muted: false, destinationLabel: 'Tasks', onMuteChange: () => undefined, onEnd: () => undefined };
const render = async (state: Parameters<typeof VoiceCallPill>[0]['state'], talk = none, muted = false): Promise<void> => {
  await act(async () => root.render(<VoiceCallPill {...common} state={state} talk={talk} muted={muted} />));
};
const ring = () => host.querySelector('[data-testid=voice-lock-ring]');
const lock = () => host.querySelector('[data-testid=voice-lock]');
const hint = () => host.querySelector('[data-testid=talk-key-hint]')?.textContent ?? null;
const status = () => host.querySelector('[role=status]')?.textContent ?? '';

test('arming restores the main hold-to-lock status cue', async () => {
  await render('ptt_arming');
  expect(ring()).not.toBeNull();
  expect(status()).toContain('Keep holding to lock');
  await render('ptt_capture');
  expect(ring()).toBeNull();
});

test('the sealed lock stays while hands-free across speaking and resting states, and hides when muted or unheard', async () => {
  await render('speaking', { handsFree: true, unheard: false });
  expect(lock()?.getAttribute('aria-label')).toBe('Hands-free');
  expect(ring()).toBeNull();
  await render('on_call', { handsFree: true, unheard: false });
  expect(lock()?.getAttribute('class')).toContain('text-primary');
  await render('on_call', { handsFree: true, unheard: true });
  expect(lock()).toBeNull();
  expect(status()).not.toContain('Hands-free');
  await render('speaking', { handsFree: true, unheard: false }, true);
  expect(lock()).toBeNull();
});

test('the word crossfades to the lock hint in place, so a quick press never sees it change', async () => {
  await render('ptt_arming');
  expect(status()).toBe('ListeningKeep holding to lock');
  expect(host.querySelector('.voice-lock-hint')?.getAttribute('aria-hidden')).toBe('true');
});

test("talk that was not heard says so with the person's own keys, in place of the destination", async () => {
  await render('on_call', { handsFree: false, unheard: true });
  expect(status()).toBe('Not listening');
  expect(hint()).toBe('Hold ⌥ to talk');
  expect(host.querySelector('[data-testid=destination]')).toBeNull();
});

test('sealed lock takes precedence over the arming sweep so two perimeter rings never stack', async () => {
  await act(async () => {
    root.render(<VoiceStatusMark bars="listening" size="sm" arming locked />);
  });
  expect(lock()?.getAttribute('aria-label')).toBe('Hands-free');
  expect(ring()).toBeNull();
});
