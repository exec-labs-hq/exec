import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { VoicePreferences, VoiceSettingsView } from '../../../platform/tauri/voice-settings.js';

const voiceSettingsGetMock = vi.hoisted(() => vi.fn<() => Promise<VoiceSettingsView>>());

vi.mock('../../../platform/tauri/voice-settings.js', () => ({
  voiceSettingsGet: voiceSettingsGetMock,
}));

import { DEFAULT_VOICE_KEYS, type VoiceKeys } from '../model/voice-keys.js';
import { useModalDialog } from '../runtime/useModalDialog.js';
import { useVoiceKeys } from '../runtime/useVoiceKeys.js';

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);

let host: HTMLDivElement;
let root: Root;
let latestKeys: VoiceKeys;

function makeSettingsView(
  overrides: Partial<VoicePreferences> = {},
  active = true,
): VoiceSettingsView {
  return {
    preferences: {
      enabled: true,
      talkKeys: 'left_option', screenTool: 'pencil',
      voice: null,
      spokenReplies: true,
      wakeWord: false,
      dictation: true,
      dictateKey: 'left_control',
      dictationLanguage: null,
      dictationSounds: true,
      ...overrides,
    },
    active,
    voices: ['Puck'],
    wakeStatus: 'off',
  };
}

function VoiceKeysProbe(): null {
  latestKeys = useVoiceKeys();
  return null;
}

function ModalDialogProbe(): React.JSX.Element {
  const ref = useModalDialog();
  return <dialog ref={ref} aria-label="Onboarding modal">Content</dialog>;
}

function flush(): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, 0);
  return promise;
}

beforeEach(() => {
  voiceSettingsGetMock.mockReset();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  host.remove();
  for (const stray of document.body.querySelectorAll('[data-core-recovery-overlay]')) {
    stray.remove();
  }
  vi.restoreAllMocks();
});

test('useVoiceKeys starts with defaults, hydrates from voiceSettingsGet, and keeps defaults on rejection', async () => {
  const deferred = Promise.withResolvers<VoiceSettingsView>();
  voiceSettingsGetMock.mockReturnValueOnce(deferred.promise);

  await act(async () => {
    root.render(<VoiceKeysProbe />);
  });
  expect(latestKeys).toEqual({
    talkKeys: 'left_option',
    dictateKey: 'left_control',
    screenTool: 'pencil',
    voiceOn: true,
    dictationOn: true,
  });

  await act(async () => {
    deferred.resolve(
      makeSettingsView({ talkKeys: 'right_option', dictateKey: 'right_control', screenTool: 'area', dictation: false }, true),
    );
    await deferred.promise;
  });
  expect(latestKeys).toEqual({
    talkKeys: 'right_option',
    dictateKey: 'right_control',
    screenTool: 'area',
    voiceOn: true,
    dictationOn: false,
  });
  // Remount with rejection: keeps DEFAULT_VOICE_KEYS without throwing.
  await act(async () => {
    root.unmount();
  });
  root = createRoot(host);
  voiceSettingsGetMock.mockRejectedValueOnce(new Error('ipc unavailable'));
  await act(async () => {
    root.render(<VoiceKeysProbe />);
  });
  await act(async () => {
    await flush();
  });
  expect(latestKeys).toEqual(DEFAULT_VOICE_KEYS);
});

test('useVoiceKeys derives dictationOn from active && dictation and ignores late responses after unmount', async () => {
  voiceSettingsGetMock.mockResolvedValueOnce(makeSettingsView({ dictation: true }, false));
  await act(async () => {
    root.render(<VoiceKeysProbe />);
  });
  expect(latestKeys.voiceOn).toBe(false);
  expect(latestKeys.dictationOn).toBe(false);

  await act(async () => {
    root.unmount();
  });
  root = createRoot(host);

  const late = Promise.withResolvers<VoiceSettingsView>();
  voiceSettingsGetMock.mockReturnValueOnce(late.promise);
  await act(async () => {
    root.render(<VoiceKeysProbe />);
  });
  expect(latestKeys).toEqual(DEFAULT_VOICE_KEYS);

  await act(async () => {
    root.unmount();
  });
  await act(async () => {
    late.resolve(makeSettingsView({ talkKeys: 'right_option', dictateKey: 'right_control' }, false));
    await late.promise;
  });
  expect(latestKeys).toEqual(DEFAULT_VOICE_KEYS);
});

test('useModalDialog opens non-modal dialog, marks non-popover siblings inert, yields to CoreRecoveryOverlay, and cleans up on unmount', async () => {
  await act(async () => {
    root.render(
      <>
        <div id="console-sibling"><button type="button">Console button</button></div>
        <ModalDialogProbe />
        <div popover="manual" id="toast-vp"><button type="button">Dismiss toast</button></div>
      </>,
    );
  });
  const dialog = host.querySelector('dialog')!;
  const consoleSibling = host.querySelector<HTMLElement>('#console-sibling')!;
  const toastVp = host.querySelector<HTMLElement>('#toast-vp')!;

  expect(dialog.open).toBe(true);
  expect(consoleSibling.inert).toBe(true);
  expect(toastVp.inert).toBe(false);

  const cancelEvent = new Event('cancel', { cancelable: true });
  dialog.dispatchEvent(cancelEvent);
  expect(cancelEvent.defaultPrevented).toBe(true);

  const escapeEvent = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  dialog.dispatchEvent(escapeEvent);
  expect(escapeEvent.defaultPrevented).toBe(true);

  const overlay = document.createElement('div');
  overlay.setAttribute('data-core-recovery-overlay', 'true');
  await act(async () => {
    document.body.append(overlay);
    await flush();
  });
  expect(dialog.open).toBe(false);
  expect(consoleSibling.inert).toBe(false);

  await act(async () => {
    overlay.remove();
    await flush();
  });
  expect(dialog.open).toBe(true);
  expect(consoleSibling.inert).toBe(true);
  expect(toastVp.inert).toBe(false);

  await act(async () => {
    root.unmount();
  });
  expect(dialog.open).toBe(false);
  expect(consoleSibling.inert).toBe(false);

  const postCancel = new Event('cancel', { cancelable: true });
  dialog.dispatchEvent(postCancel);
  expect(postCancel.defaultPrevented).toBe(false);

  const postEscape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  dialog.dispatchEvent(postEscape);
  expect(postEscape.defaultPrevented).toBe(false);
});
