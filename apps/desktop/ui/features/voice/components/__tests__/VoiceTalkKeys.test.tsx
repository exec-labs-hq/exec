import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { VoiceCallPill } from '../VoiceCallPill.js';
import { VoiceHuddleDock } from '../VoiceHuddleDock.js';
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
type Surface = 'pill' | 'dock' | 'rail';
const render = async (surface: Surface, state: Parameters<typeof VoiceCallPill>[0]['state'], talk = none, muted = false): Promise<void> => {
  await act(async () => {
    root.render(surface === 'pill'
      ? <VoiceCallPill {...common} state={state} talk={talk} muted={muted} />
      : <VoiceHuddleDock {...common} state={state} talk={talk} muted={muted} collapsed={surface === 'rail'} onChoose={() => undefined} />);
  });
};
const ring = () => host.querySelector('[data-testid=voice-lock-ring]');
const lock = () => host.querySelector('[data-testid=voice-lock]');
const hint = () => host.querySelector('[data-testid=talk-key-hint]')?.textContent ?? null;
const status = () => host.querySelector('[role=status]')?.textContent ?? '';

for (const surface of ['pill', 'dock', 'rail'] as const) {
  test(`${surface}: arming restores the main hold-to-lock status cue`, async () => {
    await render(surface, 'ptt_arming');
    expect(ring()).not.toBeNull();
    expect(status()).toContain('Keep holding to lock');
    await render(surface, 'ptt_capture');
    expect(ring()).toBeNull();
  });

  test(`${surface}: the sealed lock stays while hands-free across speaking and resting states, and hides when muted or unheard`, async () => {
    await render(surface, 'speaking', { handsFree: true, unheard: false });
    if (surface === 'rail') expect(status()).toContain('Hands-free');
    else expect(lock()?.getAttribute('aria-label')).toBe('Hands-free');
    expect(ring()).toBeNull();
    await render(surface, 'on_call', { handsFree: true, unheard: false });
    if (surface === 'rail') expect(status()).toContain('Hands-free');
    else expect(lock()?.getAttribute('class')).toContain('text-primary');
    await render(surface, 'on_call', { handsFree: true, unheard: true });
    expect(lock()).toBeNull();
    expect(status()).not.toContain('Hands-free');
    await render(surface, 'speaking', { handsFree: true, unheard: false }, true);
    expect(lock()).toBeNull();
  });
}

for (const surface of ['pill', 'dock'] as const) {
  test(`${surface}: the word crossfades to the lock hint in place, so a quick press never sees it change`, async () => {
    await render(surface, 'ptt_arming');
    expect(status()).toBe('ListeningKeep holding to lock');
    expect(host.querySelector('.voice-lock-hint')?.getAttribute('aria-hidden')).toBe('true');
  });

  test(`${surface}: talk that was not heard says so with the person's own keys, in place of the destination`, async () => {
    await render(surface, 'on_call', { handsFree: false, unheard: true });
    expect(status()).toBe('Not listening');
    expect(hint()).toBe('Hold ⌥ to talk');
    expect(host.querySelector('[data-testid=destination]')).toBeNull();
  });
}

test('rail: unheard speech stays accessible without adding another status circle', async () => {
  await act(async () => {
    root.render(<VoiceHuddleDock {...common} state="on_call" talk={{ handsFree: false, unheard: true }} collapsed onExpandSidebar={() => undefined} onChoose={() => undefined} />);
  });
  expect(status()).toContain('Not listening. Hold ⌥ to talk');
  expect(host.querySelector('[data-testid=voice-huddle-expand]')?.getAttribute('title')).toContain('Not listening. Hold ⌥ to talk');
});

test('sealed lock takes precedence over the arming sweep so two perimeter rings never stack', async () => {
  await act(async () => {
    root.render(<VoiceStatusMark bars="listening" size="sm" arming locked />);
  });
  expect(lock()?.getAttribute('aria-label')).toBe('Hands-free');
  expect(ring()).toBeNull();
});
