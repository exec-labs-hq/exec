import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { SessionState, StateChangedPayload, VoiceCaptionPayload } from '../../../platform/tauri/event-contract.js';
import type { OnboardingGestureResult, OnboardingVoiceGesture } from '../../../platform/tauri/onboarding-voice.js';
import type * as VoiceSettingsModule from '../../../platform/tauri/voice-settings.js';
import type { VoicePreferences, VoiceSettingsView } from '../../../platform/tauri/voice-settings.js';
import { SceneBotProvider } from '../components/scenes/bot-context.js';
import { ScreenPracticeScene } from '../components/scenes/ScreenPracticeScene.js';
import { DEFAULT_VOICE_KEYS, stepKeys } from '../model/voice-keys.js';

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);

const BASE_PREFS: VoicePreferences = {
  enabled: true, talkKeys: 'left_option', screenTool: 'pencil', voice: null, spokenReplies: true, wakeWord: false,
  dictation: true, dictateKey: 'left_control', dictationLanguage: null, dictationSounds: true,
};

const mocks = vi.hoisted(() => {
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  const gestureSpy = vi.fn<(g: OnboardingVoiceGesture, image?: string) => Promise<OnboardingGestureResult>>(
    async () => ({ accepted: true, screenContextShared: true }),
  );
  const settingsGetSpy = vi.fn<() => Promise<VoiceSettingsView>>();
  const settingsSetSpy = vi.fn<(prefs: VoicePreferences) => Promise<VoiceSettingsView>>();
  const metricIncSpy = vi.fn();
  return {
    listeners,
    gestureSpy,
    settingsGetSpy,
    settingsSetSpy,
    metricIncSpy,
    emit: (event: string, payload: unknown) => {
      for (const fn of listeners.get(event) ?? []) fn(payload);
    },
    reset: () => {
      listeners.clear();
      gestureSpy.mockReset();
      gestureSpy.mockImplementation(async () => ({ accepted: true, screenContextShared: true }));
      settingsGetSpy.mockReset();
      settingsGetSpy.mockImplementation(async () => ({
        preferences: { ...BASE_PREFS }, active: true, voices: ['Puck'], wakeStatus: 'off',
      }));
      settingsSetSpy.mockReset();
      settingsSetSpy.mockImplementation(async (preferences) => ({
        preferences, active: true, voices: ['Puck'], wakeStatus: 'off',
      }));
      metricIncSpy.mockReset();
    },
  };
});

vi.mock('../../../platform/tauri/events.js', () => ({
  on: async (event: string, handler: (payload: unknown) => void) => {
    let set = mocks.listeners.get(event);
    if (!set) { set = new Set(); mocks.listeners.set(event, set); }
    set.add(handler);
    return () => { set!.delete(handler); };
  },
}));
vi.mock('../../../platform/tauri/state.js', () => ({
  getState: async () => ({ state: null, error: null, muted: false }),
}));
vi.mock('../../../platform/tauri/onboarding-voice.js', () => ({
  onboardingDictationGesture: async () => ({ accepted: true }),
  onboardingVoiceGesture: (...args: Parameters<typeof mocks.gestureSpy>) => mocks.gestureSpy(...args),
}));
vi.mock('../../../platform/tauri/voice.js', () => ({ setVoiceMuted: async () => undefined }));
vi.mock('../../../platform/tauri/voice-settings.js', async (importOriginal) => ({
  ...(await importOriginal<typeof VoiceSettingsModule>()),
  voiceSettingsGet: () => mocks.settingsGetSpy(),
  voiceSettingsSet: (prefs: VoicePreferences) => mocks.settingsSetSpy(prefs),
}));
vi.mock('../../../platform/metrics/index.js', () => ({
  metrics: { inc: (...args: unknown[]) => mocks.metricIncSpy(...args) },
}));
vi.mock('../runtime/screen-practice-image.js', () => ({
  screenPracticeImage: (tool: string, points: readonly unknown[]) =>
    points.length >= 2 ? `jpeg-${tool}-${points.length}` : null,
}));

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  mocks.reset();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  host.remove();
});

const key = (type: 'keydown' | 'keyup', code: string, keyName = code): void => {
  window.dispatchEvent(new KeyboardEvent(type, { code, key: keyName, bubbles: true, cancelable: true }));
};
const emitState = (state: SessionState, mode: StateChangedPayload['mode'] = 'push_to_talk'): void => {
  mocks.emit('state:changed', { state, mode, session_id: 's1' });
};
const emitCaption = (role: VoiceCaptionPayload['role'], delta: string): void => {
  mocks.emit('voice:caption', { sessionId: 's1', role, delta });
};

function drawMark(surface: HTMLElement): void {
  vi.spyOn(surface, 'getBoundingClientRect').mockReturnValue({
    x: 0, y: 0, left: 0, top: 0, right: 200, bottom: 200, width: 200, height: 200, toJSON: () => ({}),
  });
  surface.setPointerCapture = vi.fn();
  surface.hasPointerCapture = vi.fn(() => true);
  surface.releasePointerCapture = vi.fn();
  surface.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, button: 0, isPrimary: true, clientX: 20, clientY: 20, bubbles: true }));
  surface.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, button: 0, isPrimary: true, clientX: 80, clientY: 80, bubbles: true }));
  surface.dispatchEvent(new PointerEvent('pointerup', { pointerId: 1, button: 0, isPrimary: true, clientX: 140, clientY: 120, bubbles: true }));
}

test('orders [Magic Pencil, Select Area], hydrates saved screenTool, persists explicit toggle guarded against stale races, and uses type-display', async () => {
  const keys = stepKeys('hands_free', DEFAULT_VOICE_KEYS);
  await act(async () => {
    root.render(<ScreenPracticeScene available keys={keys} pressed={new Set()} />);
  });

  const radios = [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
  expect(radios.map((r) => r.textContent?.trim())).toEqual(['Magic Pencil', 'Select Area']);
  expect(radios[0]!.getAttribute('aria-checked')).toBe('true');

  const heading = host.querySelector('h2')!;
  expect(heading.className).toContain('type-display');
  expect(heading.className).not.toContain('type-title');

  // Hydrates 'area' prop before user manually selects a tool.
  await act(async () => {
    root.render(<ScreenPracticeScene available keys={keys} pressed={new Set()} screenTool="area" />);
  });
  expect(radios[1]!.getAttribute('aria-checked')).toBe('true');

  // Stale settings read from first click must not overwrite a newer second click.
  const firstRead = Promise.withResolvers<VoiceSettingsView>();
  mocks.settingsGetSpy.mockReturnValueOnce(firstRead.promise);
  await act(async () => { radios[0]!.click(); });
  expect(radios[0]!.getAttribute('aria-checked')).toBe('true');
  await act(async () => { radios[1]!.click(); });
  expect(mocks.settingsSetSpy).toHaveBeenCalledTimes(1);
  expect(mocks.settingsSetSpy).toHaveBeenLastCalledWith(expect.objectContaining({ screenTool: 'area' }));

  await act(async () => {
    firstRead.resolve({ preferences: { ...BASE_PREFS }, active: true, voices: ['Puck'], wakeStatus: 'off' });
    await firstRead.promise;
  });
  expect(mocks.settingsSetSpy).toHaveBeenCalledTimes(1);

  // Unmount before pending read resolves never calls voiceSettingsSet.
  const unmountRead = Promise.withResolvers<VoiceSettingsView>();
  mocks.settingsGetSpy.mockReturnValueOnce(unmountRead.promise);
  await act(async () => { radios[0]!.click(); });
  await act(async () => { root.unmount(); });
  await act(async () => {
    unmountRead.resolve({ preferences: { ...BASE_PREFS }, active: true, voices: ['Puck'], wakeStatus: 'off' });
    await unmountRead.promise;
  });
  expect(mocks.settingsSetSpy).toHaveBeenCalledTimes(1);
  root = createRoot(host);
});

test('clears mark on window Escape, records metric, resets Turn 2 reply, renders VoiceCallPill bottom-right, and resets on_call context on tool switch', async () => {
  const rightKeys = stepKeys('hands_free', { ...DEFAULT_VOICE_KEYS, talkKeys: 'right_option' });
  const externalBtn = document.createElement('button');
  document.body.append(externalBtn);
  externalBtn.focus();

  await act(async () => {
    root.render(
      <SceneBotProvider value={{ name: 'Atlas', appearance: 'teal', harnessId: 'codex', harnessName: 'Codex', model: null }}>
        <ScreenPracticeScene available keys={rightKeys} pressed={new Set()} screenTool="pencil" />
      </SceneBotProvider>,
    );
  });

  const surface = host.querySelector<HTMLElement>('[role="group"][aria-label="Report selection"]')!;
  await act(async () => { drawMark(surface); });
  expect(surface.querySelector('svg')).not.toBeNull();

  // Window Escape clears drawn mark even when focus is outside the scene.
  await act(async () => { key('keydown', 'Escape', 'Escape'); });
  expect(surface.querySelector('svg')).toBeNull();
  // Turn 1: Right Option PTT sends mark, records metric, renders VoiceCallPill in bottom-right Voice Bell, and clears mark on reply.
  await act(async () => { drawMark(surface); });
  await act(async () => {
    key('keydown', 'AltRight', 'Alt');
    emitState('ptt_capture');
  });
  const bell = host.querySelector('[role="group"][aria-label="Voice Bell"]')!;
  expect(bell.parentElement?.className).toContain('items-end');
  expect(bell.parentElement?.className).toContain('justify-end');
  expect(bell.querySelector('.voice-call-pill')).not.toBeNull();

  await act(async () => {
    key('keyup', 'AltRight', 'Alt');
  });
  expect(mocks.gestureSpy).toHaveBeenCalledWith('ptt_up', 'jpeg-pencil-3');
  expect(mocks.metricIncSpy).toHaveBeenCalledWith('exec_ui_onboarding_screen_practice_total', { tool: 'pencil' });

  await act(async () => {
    emitState('speaking');
    emitCaption('assistant', 'First answer.');
    emitState('on_call');
  });
  expect(host.textContent).toContain('First answer.');
  expect(surface.querySelector('svg')).toBeNull();

  // Turn 2 without user caption resets Turn 1 reply instead of concatenating, and clears Turn 2 mark on reply.
  await act(async () => { drawMark(surface); });
  expect(surface.querySelector('svg')).not.toBeNull();
  await act(async () => {
    key('keydown', 'AltRight', 'Alt');
    emitState('ptt_arming');
    key('keyup', 'AltRight', 'Alt');
    emitState('speaking');
    emitCaption('assistant', 'Second answer.');
    emitState('on_call');
  });
  expect(host.textContent).not.toContain('First answer.');
  expect(host.textContent).toContain('Second answer.');
  expect(surface.querySelector('svg')).toBeNull();

  // Unanswered PTT upload waiting in on_call resets session context when switching tools.
  await act(async () => {
    drawMark(surface);
  });
  await act(async () => {
    key('keydown', 'AltRight', 'Alt');
    emitState('ptt_capture');
    key('keyup', 'AltRight', 'Alt');
    emitState('on_call');
  });
  mocks.gestureSpy.mockClear();
  const areaRadio = [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')][1]!;
  await act(async () => { areaRadio.click(); });
  expect(mocks.gestureSpy).toHaveBeenCalledWith('end');

  externalBtn.remove();
});
