import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { SessionState, VoiceCaptionPayload } from '../../../platform/tauri/event-contract.js';
import type {
  OnboardingGestureResult,
  OnboardingVoiceGesture,
} from '../../../platform/tauri/onboarding-voice.js';
import type * as SettingsPublic from '../../settings/public.js';
import { KeyPracticeBody } from '../components/KeyPracticeBody.js';
import { CallDemo } from '../components/scenes/CallDemo.js';
import { DictationDemo } from '../components/scenes/DictationDemo.js';
import { DEFAULT_VOICE_KEYS, keysLabel, stepKeys } from '../model/voice-keys.js';
import { useOnboardingVoice } from '../runtime/useOnboardingVoice.js';

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);

const bus = vi.hoisted(() => {
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  const gestureSpy = vi.fn<(g: OnboardingVoiceGesture) => Promise<OnboardingGestureResult>>(
    async () => ({ accepted: true }),
  );
  const muteSpy = vi.fn<(muted: boolean) => Promise<void>>(async () => undefined);
  return {
    listeners,
    gestureSpy,
    muteSpy,
    emit: (event: string, payload: unknown) => {
      for (const fn of listeners.get(event) ?? []) fn(payload);
    },
    reset: () => {
      listeners.clear();
      gestureSpy.mockReset();
      gestureSpy.mockImplementation(async () => ({ accepted: true }));
      muteSpy.mockClear();
    },
  };
});

vi.mock('../../../platform/tauri/events.js', () => ({
  on: async (event: string, handler: (payload: unknown) => void) => {
    let set = bus.listeners.get(event);
    if (!set) {
      set = new Set();
      bus.listeners.set(event, set);
    }
    set.add(handler);
    return () => { set!.delete(handler); };
  },
}));

vi.mock('../../../platform/tauri/state.js', () => ({
  getState: async () => ({ state: null, error: null, muted: false }),
}));

vi.mock('../../../platform/tauri/onboarding-voice.js', () => ({
  onboardingDictationGesture: async () => ({ accepted: true }),
  onboardingVoiceGesture: (gesture: OnboardingVoiceGesture) => bus.gestureSpy(gesture),
}));

vi.mock('../../../platform/tauri/voice.js', () => ({
  setVoiceMuted: (muted: boolean) => bus.muteSpy(muted),
}));

vi.mock('../../settings/public.js', async (importOriginal) => {
  const actual = await importOriginal<typeof SettingsPublic>();
  return {
    ...actual,
    usePermissionGrants: () => ({
      permissions: {
        platform: 'macos' as const,
        accessibility: 'granted' as const,
        screenRecording: 'granted' as const,
        microphone: 'granted' as const,
        inputMonitoring: 'not_granted' as const,
      },
      settingUp: null,
      refresh: async () => undefined,
      setup: async () => undefined,
    }),
  };
});

function VoiceHarness({ step }: { step: 'voice' | 'hands_free' | null }): React.JSX.Element {
  const keys = step ? stepKeys(step, DEFAULT_VOICE_KEYS) : [];
  const voice = useOnboardingVoice(step, true, keys);
  if (!step) return <div>closed</div>;
  const phase = step === 'hands_free' && voice.endedAfterSpeech && voice.sessionState === 'idle'
    ? 'ended'
    : voice.sessionState === 'speaking'
      ? 'speaking'
      : voice.sessionState === 'handsfree_locked' || voice.handsFreeLocked
        ? 'locked'
        : voice.sessionState === 'ptt_capture'
          ? 'listening'
          : 'idle';
  return (
    <div>
      <KeyPracticeBody
        step={step}
        keys={keys}
        done={voice.completed}
        available
        phase={phase}
        refusal={voice.refusal}
      />
      <CallDemo
        voice={voice}
        handsFree={step === 'hands_free'}
        keyLabel={keysLabel(keys)}
        botName="Atlas"
        agent={{ harnessId: 'antigravity_cli', harnessName: 'Antigravity' }}
      />
    </div>
  );
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  bus.reset();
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

const emitState = (state: SessionState): void => {
  bus.emit('state:changed', { state, mode: 'push_to_talk', session_id: 's1' });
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

test('hands-free locks on Option + Command in either finger order, stays open after key release, and ends on Escape', async () => {
  await act(async () => { root.render(<VoiceHarness step="hands_free" />); });

  const status = () => host.querySelector('[role="status"]')?.textContent ?? '';
  expect(status()).toContain('Hold left option + left command, then say something like "Hey, hello".');

  // Simultaneous press where Command lands slightly before Option still locks cleanly.
  await act(async () => {
    key('keydown', 'MetaLeft', 'Meta');
    key('keydown', 'AltLeft', 'Alt');
    emitState('handsfree_locked');
  });
  expect(bus.gestureSpy).toHaveBeenCalledWith('handsfree_lock');
  expect(status()).toContain('Hands-free is on - say something like "Hey, hello" with no keys held.');

  await act(async () => {
    key('keyup', 'AltLeft', 'Alt');
    key('keyup', 'MetaLeft', 'Meta');
  });
  expect(bus.gestureSpy).not.toHaveBeenCalledWith('ptt_up');

  await act(async () => {
    emitCaption('user', 'Hey, hello');
    emitCaption('assistant', 'Hi! I can hear you hands-free.');
  });
  expect(host.textContent).toContain('Hey, hello');
  expect(host.textContent).toContain('Hi! I can hear you hands-free.');
  expect(status()).toBe('Exec heard you hands-free. Keep talking, or press Escape to end the call.');

  await act(async () => {
    key('keydown', 'Escape', 'Escape');
    emitState('idle');
  });
  expect(bus.gestureSpy).toHaveBeenCalledWith('end');
  expect(status()).toBe('Hands-free works. Press Escape anytime to end a call.');

  await act(async () => { root.render(<VoiceHarness step={null} />); });
  expect(bus.gestureSpy).toHaveBeenLastCalledWith('leave');
});

test('idle prompt pill sizes to its single-line chord label instead of squeezing onto two lines', async () => {
  await act(async () => { root.render(<VoiceHarness step="hands_free" />); });

  const pill = host.querySelector<HTMLElement>('[data-testid="onboarding-idle-pill"]');
  expect(pill).not.toBeNull();
  expect(pill!.className).toContain('w-fit');
  expect(pill!.className).toContain('rounded-dock');
  expect(pill!.className).not.toContain('rounded-pill');
  expect(pill!.className).not.toContain('w-[234px]');
  const label = pill!.querySelector('span');
  expect(label?.textContent).toBe('Hold left option + left command and speak');
  expect(label?.className).toContain('whitespace-nowrap');

  await act(async () => {
    root.render(
      <DictationDemo
        dictation={{ text: '', setText: () => undefined, pill: null, dictated: false, emptyTake: false, refusal: null, onAction: () => undefined }}
        keyLabel="left control"
      />,
    );
  });
  const dictationPill = host.querySelector<HTMLElement>('[data-testid="onboarding-idle-pill"]');
  expect(dictationPill).not.toBeNull();
  expect(dictationPill!.className).toContain('w-fit');
  expect(dictationPill!.className).toContain('rounded-dock');
  expect(dictationPill!.className).not.toContain('rounded-pill');
  const dictationLabel = dictationPill!.querySelector('span');
  expect(dictationLabel?.textContent).toBe('Hold left control and speak');
  expect(dictationLabel?.className).toContain('whitespace-nowrap');
});
