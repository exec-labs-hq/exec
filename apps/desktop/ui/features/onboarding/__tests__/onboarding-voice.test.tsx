import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type {
  PermissionSnapshot, SessionState, StateChangedPayload, VoiceCaptionPayload,
} from '../../../platform/tauri/event-contract.js';
import type {
  OnboardingDictationGesture, OnboardingGestureResult, OnboardingVoiceGesture,
} from '../../../platform/tauri/onboarding-voice.js';
import type * as SettingsPublic from '../../settings/public.js';
import { KeyPracticeBody } from '../components/KeyPracticeBody.js';
import { AgentSetupScene } from '../components/scenes/AgentSetupScene.js';
import { SceneBotProvider } from '../components/scenes/bot-context.js';
import { CallDemo } from '../components/scenes/CallDemo.js';
import { DictationDemo } from '../components/scenes/DictationDemo.js';
import { SceneWindow } from '../components/scenes/SceneWindow.js';
import { DEFAULT_VOICE_KEYS, keysLabel, stepKeys } from '../model/voice-keys.js';
import { useOnboardingDictation } from '../runtime/useOnboardingDictation.js';
import { useOnboardingVoice } from '../runtime/useOnboardingVoice.js';
Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);

const bus = vi.hoisted(() => {
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  let micState: 'granted' | 'not_granted' = 'granted';
  const gestureSpy = vi.fn<(g: OnboardingVoiceGesture, image?: string) => Promise<OnboardingGestureResult>>(
    async () => ({ accepted: true }),
  );
  const dictGestureSpy = vi.fn<(g: OnboardingDictationGesture) => Promise<OnboardingGestureResult>>(
    async () => ({ accepted: true }),
  );
  const muteSpy = vi.fn<(muted: boolean) => Promise<void>>(async () => undefined);
  return {
    listeners, gestureSpy, dictGestureSpy, muteSpy,
    getMic: () => micState,
    setMic: (next: 'granted' | 'not_granted') => { micState = next; },
    emit: (event: string, payload: unknown) => {
      for (const fn of listeners.get(event) ?? []) fn(payload);
    },
    reset: () => {
      listeners.clear();
      micState = 'granted';
      gestureSpy.mockReset();
      gestureSpy.mockImplementation(async () => ({ accepted: true }));
      dictGestureSpy.mockReset();
      dictGestureSpy.mockImplementation(async () => ({ accepted: true }));
      muteSpy.mockClear();
    },
  };
});

vi.mock('../../../platform/tauri/events.js', () => ({
  on: async (event: string, handler: (payload: unknown) => void) => {
    let set = bus.listeners.get(event);
    if (!set) { set = new Set(); bus.listeners.set(event, set); }
    set.add(handler);
    return () => { set!.delete(handler); };
  },
}));
vi.mock('../../../platform/tauri/state.js', () => ({ getState: async () => ({ state: null, error: null, muted: false }) }));
vi.mock('../../../platform/tauri/dictation.js', () => ({
  dictationView: async () => ({ pill: null }), dictationAct: async () => undefined, onDictationView: async () => () => undefined,
}));
vi.mock('../../../platform/tauri/onboarding-voice.js', () => ({
  onboardingDictationGesture: (g: OnboardingDictationGesture) => bus.dictGestureSpy(g),
  onboardingVoiceGesture: (...args: Parameters<typeof bus.gestureSpy>) => bus.gestureSpy(...args),
}));
vi.mock('../../../platform/tauri/voice.js', () => ({ setVoiceMuted: (muted: boolean) => bus.muteSpy(muted) }));
vi.mock('../../settings/public.js', async (importOriginal) => ({
  ...(await importOriginal<typeof SettingsPublic>()),
  usePermissionGrants: () => ({
    permissions: { platform: 'macos' as const, accessibility: 'granted' as const, screenRecording: 'granted' as const, microphone: bus.getMic(), inputMonitoring: 'not_granted' as const },
    settingUp: null, refresh: async () => undefined, setup: async () => undefined,
  }),
}));

function VoiceHarness({ step }: { step: 'voice' | 'hands_free' | null }): React.JSX.Element {
  const keys = step ? stepKeys(step, DEFAULT_VOICE_KEYS) : [];
  const voice = useOnboardingVoice(step, true, keys);
  if (!step) return <div>closed</div>;
  const phase = step === 'hands_free' && voice.endedAfterSpeech && voice.sessionState === 'idle'
    ? 'ended'
    : voice.sessionState === 'speaking' ? 'speaking'
      : voice.sessionState === 'handsfree_locked' || voice.handsFreeLocked ? 'locked'
        : voice.sessionState === 'ptt_capture' || voice.sessionState === 'ptt_arming' ? 'listening' : 'idle';
  return (
    <div>
      <KeyPracticeBody step={step} keys={keys} done={voice.completed} available phase={phase} refusal={voice.refusal} />
      <CallDemo voice={voice} keyLabel={keysLabel(keys)} />
    </div>
  );
}

let host: HTMLDivElement;
let root: Root;
beforeEach(() => { bus.reset(); host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => { root.unmount(); }); host.remove(); });

const key = (type: 'keydown' | 'keyup', code: string, keyName = code): void => {
  window.dispatchEvent(new KeyboardEvent(type, { code, key: keyName, bubbles: true, cancelable: true }));
};
const emitState = (state: SessionState, mode: StateChangedPayload['mode'] = state === 'handsfree_locked' ? 'hands_free' : 'push_to_talk'): void => {
  bus.emit('state:changed', { state, mode, session_id: 's1' });
};
const emitCaption = (role: VoiceCaptionPayload['role'], delta: string): void => {
  bus.emit('voice:caption', { sessionId: 's1', role, delta });
};
test('push-to-talk streams user speech into the input box, commits on release, and renders Exec spoken reply', async () => {
  await act(async () => { root.render(<VoiceHarness step="voice" />); });

  const status = () => host.querySelector('[role="status"]')?.textContent ?? '';
  const textarea = () => host.querySelector<HTMLTextAreaElement>('textarea')!;

  expect(status()).toContain('Hold left option, say something like "Hey, hello", and let go.');

  await act(async () => {
    key('keydown', 'AltLeft', 'Alt');
    emitState('ptt_capture');
    emitCaption('user', 'Hey, ');
    emitCaption('user', 'hello');
  });
  expect(bus.gestureSpy).toHaveBeenCalledWith('ptt_down');
  expect(textarea().value).toBe('Hey, hello');

  await act(async () => {
    key('keyup', 'AltLeft', 'Alt');
    emitState('speaking');
    emitCaption('assistant', 'Hey there, ');
    emitCaption('assistant', 'good to meet you.');
  });
  expect(bus.gestureSpy).toHaveBeenCalledWith('ptt_up');
  expect(textarea().value).toBe('');
  expect(host.textContent).toContain('Hey, hello');
  expect(host.textContent).toContain('Hey there, good to meet you.');

  await act(async () => { emitState('on_call'); });
  expect(status()).toBe('That is how you talk to your bot, from any app.');
});

test('practice pill shows hands-free lock on hold-to-lock and when first snapshot is speaking', async () => {
  await act(async () => { root.render(<VoiceHarness step="voice" />); });
  await act(async () => { key('keydown', 'AltLeft', 'Alt'); emitState('handsfree_locked'); });
  expect(host.querySelector('.voice-call-pill [data-testid="voice-lock"]')).not.toBeNull();

  await act(async () => { root.render(<VoiceHarness step="hands_free" />); });
  bus.gestureSpy.mockClear();
  await act(async () => {
    key('keydown', 'AltLeft', 'Alt'); emitState('ptt_capture');
    key('keydown', 'MetaLeft', 'Meta'); key('keyup', 'MetaLeft', 'Meta'); key('keyup', 'AltLeft', 'Alt');
    emitState('speaking', 'hands_free');
  });
  expect(host.querySelector('.voice-call-pill [data-testid="voice-lock"]')).not.toBeNull();
  expect(bus.gestureSpy).not.toHaveBeenCalledWith('ptt_up');
});

test('hands-free locks in either finger order, stays open on keyup, ends on Escape, and sizes idle prompt pills to one line', async () => {
  await act(async () => { root.render(<VoiceHarness step="hands_free" />); });
  const status = () => host.querySelector('[role="status"]')?.textContent ?? '';
  expect(status()).toContain('Hold left option + left command, then say something like "Hey, hello".');

  const pill = host.querySelector<HTMLElement>('[data-testid="onboarding-idle-pill"]')!;
  expect(pill.className).toContain('w-fit');
  expect(pill.className).toContain('rounded-dock');
  expect(pill.querySelector('span')?.textContent).toBe('Hold left option + left command and speak');
  expect(pill.querySelector('span')?.className).toContain('whitespace-nowrap');

  await act(async () => { key('keydown', 'MetaLeft', 'Meta'); key('keydown', 'AltLeft', 'Alt'); emitState('handsfree_locked'); });
  expect(bus.gestureSpy).toHaveBeenCalledWith('handsfree_lock');
  expect(status()).toContain('Hands-free is on - say something like "Hey, hello" with no keys held.');

  await act(async () => { key('keyup', 'AltLeft', 'Alt'); key('keyup', 'MetaLeft', 'Meta'); });
  expect(bus.gestureSpy).not.toHaveBeenCalledWith('ptt_up');

  await act(async () => { emitCaption('user', 'Hey, hello'); emitCaption('assistant', 'Hi! I can hear you hands-free.'); });
  expect(host.textContent).toContain('Hi! I can hear you hands-free.');
  expect(status()).toBe('Exec heard you hands-free. Keep talking, or press Escape to end the call.');

  await act(async () => { key('keydown', 'Escape', 'Escape'); emitState('idle'); });
  expect(bus.gestureSpy).toHaveBeenCalledWith('end');
  expect(status()).toBe('Hands-free works. Press Escape anytime to end a call.');

  await act(async () => { root.render(<VoiceHarness step={null} />); });
  expect(bus.gestureSpy).toHaveBeenLastCalledWith('leave');

  await act(async () => {
    root.render(<DictationDemo dictation={{ text: '', setText: () => undefined, pill: null, dictated: false, emptyTake: false, refusal: null, onAction: () => undefined }} keyLabel="left control" />);
  });
  const dictPill = host.querySelector<HTMLElement>('[data-testid="onboarding-idle-pill"]')!;
  expect(dictPill.className).toContain('w-fit');
  expect(dictPill.querySelector('span')?.textContent).toBe('Hold left control and speak');
  expect(host.querySelector('h2')!.className).toContain('type-display');
  expect(host.querySelector('h2')!.className).not.toContain('type-title');
});

test('gates cross-step voice:transcript leaks, ignores non-target keys during PTT hold, and covers ptt_arming + readOnly tabIndex + CSS tokens', async () => {
  await act(async () => { root.render(<VoiceHarness step="voice" />); });
  const textarea = () => host.querySelector<HTMLTextAreaElement>('textarea')!;
  expect(textarea().tabIndex).toBe(-1);
  expect(host.querySelector('h2')!.className).toContain('type-display');
  expect(host.querySelector('h2')!.className).not.toContain('type-title');

  await act(async () => {
    key('keydown', 'AltLeft', 'Alt');
    emitState('ptt_arming');
  });
  expect(host.textContent).toContain('Listening - say something like "Hey, hello"');

  // Non-target modifier keys during PTT hold must NOT hang up the call.
  await act(async () => {
    key('keydown', 'ShiftLeft', 'Shift');
    key('keydown', 'MetaRight', 'Meta');
  });
  expect(bus.gestureSpy).not.toHaveBeenCalledWith('end');

  // Advancing to hands_free ignores late in-flight voice:transcript from prior step.
  await act(async () => { root.render(<VoiceHarness step="hands_free" />); });
  await act(async () => {
    bus.emit('voice:transcript', { messageId: 'm1', conversationId: 'onboarding-voice', text: 'stale words' });
  });
  expect(host.textContent).not.toContain('stale words');

  // SceneWindow bot row uses bg-muted and AgentSetupScene has no nested scroll trap inside tabpanel.
  await act(async () => {
    root.render(
      <SceneBotProvider value={{ name: 'Atlas', appearance: 'teal', harnessId: 'codex', harnessName: 'Codex', model: null }}>
        <SceneWindow route="home"><div>body</div></SceneWindow>
        <AgentSetupScene />
      </SceneBotProvider>,
    );
  });
  expect(host.innerHTML).not.toContain('bg-overlay-hover');
  const panel = host.querySelector<HTMLElement>('[role="tabpanel"]')!;
  expect(panel.tabIndex).toBe(0);
  expect(panel.className).toContain('overflow-auto');
  expect(panel.querySelector('.overflow-auto')).toBeNull();
});

test('cancels late dictation down after quick keyup and clears microphone_permission refusal on perms:changed', async () => {
  const down = Promise.withResolvers<OnboardingGestureResult>();
  bus.dictGestureSpy.mockImplementationOnce(() => down.promise);
  const target = stepKeys('dictation', DEFAULT_VOICE_KEYS)[0]!;
  function DictProbe(): React.JSX.Element {
    const dict = useOnboardingDictation(true, true, target);
    return <KeyPracticeBody step="dictation" keys={[target]} done={dict.dictated} available refusal={dict.refusal} />;
  }
  await act(async () => { root.render(<DictProbe />); });
  await act(async () => {
    key('keydown', 'ControlLeft', 'Control');
    key('keyup', 'ControlLeft', 'Control');
  });
  await act(async () => {
    down.resolve({ accepted: true });
    await down.promise;
  });
  expect(bus.dictGestureSpy).toHaveBeenLastCalledWith('cancel');

  // Refusal clears automatically when perms:changed grants microphone.
  bus.setMic('not_granted');
  bus.dictGestureSpy.mockResolvedValueOnce({ accepted: false, reason: 'microphone_permission' });
  await act(async () => { key('keydown', 'ControlLeft', 'Control'); });
  expect(host.textContent).toContain('Microphone access is off.');
  bus.setMic('granted');
  const granted: PermissionSnapshot = {
    platform: 'macos', accessibility: 'granted', screenRecording: 'granted', microphone: 'granted', inputMonitoring: 'granted',
  };
  await act(async () => { bus.emit('perms:changed', granted); });
  expect(host.textContent).not.toContain('Microphone access is off.');
});
