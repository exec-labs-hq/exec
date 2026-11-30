import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { PermissionSnapshot } from '../../../../platform/tauri/event-contract.js';
import type { VoicePreferences, VoiceSettingsView } from '../../../../platform/tauri/voice-settings.js';
import { VoiceSettingsPage } from '../VoiceSettingsPage.js';

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  set: vi.fn(),
  permissions: vi.fn(),
  setup: vi.fn(),
  restart: vi.fn(async () => undefined),
  preview: vi.fn(),
  events: new Map<string, (payload: unknown) => void>(),
}));
vi.mock('../../../../platform/tauri/voice-settings.js', () => ({
  voiceSettingsGet: mocks.get,
  voiceSettingsSet: mocks.set,
  voicePreview: mocks.preview,
}));
vi.mock('../../../../platform/tauri/permissions.js', () => ({
  permissionStatus: mocks.permissions,
  requestPermissionSetup: mocks.setup,
}));
vi.mock('../../../../platform/tauri/app.js', () => ({ restartExec: mocks.restart }));
vi.mock('../../../../components/hooks/index.js', () => ({
  useCoreEvent: (name: string, fn: (payload: unknown) => void) => { mocks.events.set(name, fn); },
}));

const base: VoicePreferences = { enabled: true, talkKeys: 'left_option', screenTool: 'pencil', voice: null, spokenReplies: true, wakeWord: false, dictation: true, dictateKey: 'left_control', dictationLanguage: null, dictationSounds: true };
const viewOf = (preferences: VoicePreferences, active = true, wakeStatus: VoiceSettingsView['wakeStatus'] = 'unsupported'): VoiceSettingsView => ({
  preferences,
  active,
  voices: ['Puck', 'Achird'],
  wakeStatus,
});
const granted: PermissionSnapshot = {
  platform: 'macos',
  accessibility: 'granted',
  screenRecording: 'granted',
  microphone: 'granted',
  inputMonitoring: 'not_granted',
};

let host: HTMLDivElement;
let root: Root;
const settle = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });
const click = (element: Element | null | undefined) => act(async () => { (element as HTMLElement).click(); });
const text = () => host.textContent ?? '';
const keycaps = () => [...host.querySelectorAll('kbd')].map((key) => key.textContent?.replace(/^[⌥⌘⌃]/, '')).filter((name) => name !== 'esc');
const voiceRadio = (name: string) => [...host.querySelectorAll('[role="radiogroup"][aria-label="Voice sound"] [role="radio"]')]
  .find((item) => item.textContent?.startsWith(name)) as HTMLButtonElement | undefined;
/** Push to talk is the first Change on the page; Dictation's follows it. */
const talkKeysChange = () => [...host.querySelectorAll('button')].filter((item) => item.textContent === 'Change').at(0);
const radio = (name: string) => [...host.querySelectorAll('[role="radio"]')].find((item) => item.textContent === name);
const toggle = (label: string) => [...host.querySelectorAll('[role="switch"]')]
  .find((item) => host.querySelector(`label[for="${item.id}"]`)?.textContent === label);

beforeEach(async () => {
  window.localStorage.clear();
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  mocks.get.mockResolvedValue(viewOf(base));
  mocks.set.mockImplementation(async (next: VoicePreferences) => viewOf(next));
  mocks.permissions.mockResolvedValue(granted);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

async function open() {
  await act(async () => root.render(<VoiceSettingsPage />));
  await settle();
}

test('the floating widget can be hidden and the choice survives reopening settings', async () => {
  await open();
  expect((toggle('Floating voice widget') as HTMLInputElement)?.checked).toBe(true);
  expect(text()).toContain('drag it to any corner of your screen');
  expect(text()).not.toContain('drag it anywhere on your screen');
  await click(toggle('Floating voice widget'));
  expect((toggle('Floating voice widget') as HTMLInputElement)?.checked).toBe(false);
  await act(async () => root.unmount());
  root = createRoot(host);
  await open();
  expect((toggle('Floating voice widget') as HTMLInputElement)?.checked).toBe(false);
  expect(mocks.set).not.toHaveBeenCalled();
});

test('shows the saved choices, the voices on offer, and that voice is on', async () => {
  await open();
  expect(host.querySelector('#settings-section-heading')?.textContent).toBe('Voice and dictation');
  expect(text()).toContain('On');
  expect(keycaps()).toEqual(['left option', 'left option', 'left command', 'left control']);
  expect(radio('Left Option')).toBeUndefined();
  const options = [...host.querySelectorAll('[role="radiogroup"][aria-label="Voice sound"] [role="radio"]')]
    .map((o) => o.querySelector('[data-voice-label]')?.textContent);
  expect(options).toEqual(['Default', 'Juno']);
  expect(text()).not.toMatch(/marin|cedar|alloy/i);
  expect(text()).toContain('Used across all bots and projects');
  expect(text()).not.toMatch(/Baymax|companion|Gemini/);
  expect(host.querySelector('.bot-avatar')).toBeNull();
  expect(text()).toContain('Friendly and energetic');
  expect(voiceRadio('Default')?.getAttribute('aria-checked')).toBe('true');
  // Only the chosen voice carries the Selected token, so every other row starts with no mark.
  expect(host.textContent?.match(/Selected/g)).toHaveLength(1);
  expect(text()).toContain('Push to talk');
  expect(text()).toContain('Hands-free');
  expect(text()).toContain('press the Command key beside it');
});

test('Change offers the keys, choosing one saves it, updates the keycaps and closes the choices', async () => {
  await open();
  await click(talkKeysChange());
  expect(radio('Left Option')?.getAttribute('aria-checked')).toBe('true');
  await click(radio('Right Option'));
  await settle();
  expect(mocks.set).toHaveBeenCalledWith({ ...base, talkKeys: 'right_option' });
  expect(keycaps()).toEqual(['right option', 'right option', 'right command', 'left control']);
  expect(radio('Right Option')).toBeUndefined();
});

test('hands-free uses a deliberate gesture rather than an always-on preference, and Esc stops it', async () => {
  await open();
  expect(toggle('Hands-free')).toBeUndefined();
  expect(text()).toContain('Stop');
  expect(host.textContent).toContain('esc');
});

test('choosing a variant saves its ID, and choosing the default saves null', async () => {
  vi.stubGlobal('AudioContext', class { close = async () => undefined; });
  mocks.preview.mockRejectedValueOnce(new Error('unavailable'));
  await open();
  await click(voiceRadio('Juno'));
  await settle();
  expect(mocks.set).toHaveBeenLastCalledWith({ ...base, voice: 'Achird' });
  expect(mocks.preview).toHaveBeenLastCalledWith('Achird');
  expect(document.body.textContent).toContain("Couldn't play that sample");
  await click(voiceRadio('Default'));
  await settle();
  expect(mocks.set).toHaveBeenLastCalledWith({ ...base, voice: null });
});

test('choosing a different sound keeps the shared Voice controls and scope', async () => {
  await open();
  expect(toggle('Enable voice')).toBeDefined();
  await click(voiceRadio('Juno'));
  await settle();
  expect(toggle('Enable voice')).toBeDefined();
  expect(text()).toContain('Used across all bots and projects');
  expect(text()).toContain('speak from any app');
  expect(voiceRadio('Juno')?.getAttribute('aria-checked')).toBe('true');
  expect(text()).not.toContain('Baymax');
});

test('two quick edits are saved in order and the second keeps the first', async () => {
  const order: VoicePreferences[] = [];
  mocks.set.mockImplementation(async (next: VoicePreferences) => {
    order.push(next);
    return viewOf(next);
  });
  await open();
  await click(talkKeysChange());
  await act(async () => {
    toggle('Spoken replies')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    radio('Right Option')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await settle();
  await settle();
  expect(order.map((next) => next.spokenReplies)).toEqual([false, false]);
  expect(order.at(-1)).toEqual({ ...base, spokenReplies: false, talkKeys: 'right_option' });
});

test('a failed save says so and shows what the app really has', async () => {
  await open();
  mocks.set.mockRejectedValueOnce(new Error('disk'));
  await click(talkKeysChange());
  await click(radio('Right Option'));
  await settle();
  await settle();
  expect(document.body.textContent).toContain('Could not save that change');
  expect(keycaps()).toEqual(['left option', 'left option', 'left command', 'left control']);
});

test('a failed first load is an error, not an empty page', async () => {
  mocks.get.mockRejectedValue(new Error('down'));
  await open();
  expect(document.body.textContent).toContain('Could not load your voice settings');
  expect(text()).toContain('Voice settings unavailable.');
  expect(keycaps()).toEqual([]);
});

test('turning voice off asks for a restart, and the restart action relaunches Exec', async () => {
  await open();
  expect(text()).not.toContain('Restart to turn voice off');
  await click(toggle('Enable voice'));
  await settle();
  expect(mocks.set).toHaveBeenCalledWith({ ...base, enabled: false });
  expect(text()).toContain('Restart to turn voice off');
  const restart = [...host.querySelectorAll('button')].find((item) => item.textContent === 'Restart Exec');
  await click(restart);
  expect(mocks.restart).toHaveBeenCalledTimes(1);
});

test('spoken replies is its own switch, saves only itself, and greys out the voice when off', async () => {
  await open();
  expect(voiceRadio('Juno')?.disabled).toBe(false);
  await click(toggle('Spoken replies'));
  await settle();
  expect(mocks.set).toHaveBeenLastCalledWith({ ...base, spokenReplies: false });
  expect(voiceRadio('Juno')?.disabled).toBe(true);
  await click(toggle('Spoken replies'));
  await settle();
  expect(mocks.set).toHaveBeenLastCalledWith({ ...base, spokenReplies: true });
  expect(voiceRadio('Juno')?.disabled).toBe(false);
});

test('the wake word is offered only when this build can listen, and saves only itself', async () => {
  await open();
  expect(toggle('Wake word')).toBeUndefined();
  await act(async () => root.unmount());
  root = createRoot(host);
  mocks.get.mockResolvedValue(viewOf(base, true, 'off'));
  await open();
  expect((toggle('Wake word') as HTMLInputElement)?.checked).toBe(false);
  expect(text()).toContain('Say "Hey Exec"');
  await click(toggle('Wake word'));
  expect(mocks.set).toHaveBeenCalledWith({ ...base, wakeWord: true });
});

test('the wake word row says what is really happening and is unavailable while voice is off', async () => {
  mocks.get.mockResolvedValue(viewOf({ ...base, wakeWord: true }, true, 'listening'));
  await open();
  expect(text()).toContain('Listening for "Hey Exec"');
  await act(async () => root.unmount());
  root = createRoot(host);
  mocks.get.mockResolvedValue(viewOf({ ...base, enabled: false, wakeWord: true }, true, 'listening'));
  await open();
  expect(text()).toContain('Turn on voice to use this.');
  expect((toggle('Wake word') as HTMLInputElement)?.disabled).toBe(true);
});

test('a fresh settings view after toggling overrides an earlier wake_status event', async () => {
  mocks.get.mockResolvedValue(viewOf({ ...base, wakeWord: true }, true, 'preparing'));
  mocks.set.mockImplementation(async (next: VoicePreferences) => viewOf(next, true, 'off'));
  await open();
  await act(async () => { mocks.events.get('voice:wake_status')?.({ state: 'needs_microphone' }); });
  expect(text()).toContain('microphone access first');
  await click(toggle('Wake word'));
  await settle();
  expect(text()).not.toContain('microphone access first');
});

test('keeps access management in Permissions while the keys already work', async () => {
  mocks.permissions.mockResolvedValue({ ...granted, inputMonitoring: 'granted' });
  await open();
  await settle();
  expect(text()).not.toContain('Access');
  expect(text()).not.toContain('Microphone');
  expect(text()).not.toContain('Input Monitoring');
  expect(text()).not.toContain('Screen Recording');
  expect(text()).not.toContain('Accessibility');
  expect(text()).not.toContain('Screen explanations');
  expect(mocks.setup).not.toHaveBeenCalled();
});

// Regression: without Input Monitoring the keys silently did nothing, with no hint why.
test('offers a one-click Allow when the keys cannot work without Input Monitoring', async () => {
  await open();
  await settle();
  expect(text()).toContain('Allow Input Monitoring');
  mocks.setup.mockResolvedValue({ ...granted, inputMonitoring: 'granted' });
  await click([...host.querySelectorAll('button')].find((item) => item.textContent === 'Allow'));
  expect(mocks.setup).toHaveBeenCalledWith('input_monitoring');
  await settle();
  expect(text()).not.toContain('Allow Input Monitoring');
});
