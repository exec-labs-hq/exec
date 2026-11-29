import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { DictationAction, DictationPillName, DictationView } from '../../../platform/tauri/dictation.js';
import type { DictationOnboardingPayload } from '../../../platform/tauri/event-contract.js';
import type {
  OnboardingDictationGesture,
  OnboardingGestureResult,
} from '../../../platform/tauri/onboarding-voice.js';
import type * as SettingsPublic from '../../settings/public.js';
import { KeyPracticeBody } from '../components/KeyPracticeBody.js';
import { DictationDemo } from '../components/scenes/DictationDemo.js';
import { DEFAULT_VOICE_KEYS, stepKeys } from '../model/voice-keys.js';
import { useOnboardingDictation } from '../runtime/useOnboardingDictation.js';

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);

const bus = vi.hoisted(() => {
  const pillListeners = new Set<(view: DictationView) => void>();
  const textListeners = new Set<(payload: DictationOnboardingPayload) => void>();
  let micState: 'granted' | 'not_granted' = 'granted';
  const setupSpy = vi.fn(async () => undefined);
  const gestureSpy = vi.fn<(g: OnboardingDictationGesture) => Promise<OnboardingGestureResult>>(
    async () => ({ accepted: true }),
  );
  const actionSpy = vi.fn<(a: DictationAction) => Promise<void>>(async () => undefined);
  return {
    pillListeners,
    textListeners,
    getMic: () => micState,
    setMic: (next: 'granted' | 'not_granted') => { micState = next; },
    setupSpy,
    gestureSpy,
    actionSpy,
    emitPill: (pill: DictationPillName | null) => {
      for (const listener of pillListeners) listener({ pill });
    },
    emitText: (takeId: string, text: string) => {
      for (const listener of textListeners) listener({ takeId, text });
    },
    reset: () => {
      pillListeners.clear();
      textListeners.clear();
      micState = 'granted';
      setupSpy.mockClear();
      gestureSpy.mockReset();
      gestureSpy.mockImplementation(async () => ({ accepted: true }));
      actionSpy.mockClear();
    },
  };
});

vi.mock('../../../platform/tauri/dictation.js', () => ({
  dictationView: async () => ({ pill: null }),
  dictationAct: (action: DictationAction) => bus.actionSpy(action),
  onDictationView: async (handler: (view: DictationView) => void) => {
    bus.pillListeners.add(handler);
    return () => { bus.pillListeners.delete(handler); };
  },
}));

vi.mock('../../../platform/tauri/events.js', () => ({
  on: async (event: string, handler: (payload: unknown) => void) => {
    if (event === 'dictation:onboarding') {
      const typed = handler as (payload: DictationOnboardingPayload) => void;
      bus.textListeners.add(typed);
      return () => { bus.textListeners.delete(typed); };
    }
    return () => undefined;
  },
}));

vi.mock('../../../platform/tauri/onboarding-voice.js', () => ({
  onboardingDictationGesture: (gesture: OnboardingDictationGesture) => bus.gestureSpy(gesture),
  onboardingVoiceGesture: async () => ({ accepted: true }),
}));

vi.mock('../../settings/public.js', async (importOriginal) => {
  const actual = await importOriginal<typeof SettingsPublic>();
  return {
    ...actual,
    usePermissionGrants: () => ({
      permissions: {
        platform: 'macos' as const,
        accessibility: 'not_granted' as const,
        screenRecording: 'not_granted' as const,
        microphone: bus.getMic(),
        inputMonitoring: 'not_granted' as const,
      },
      settingUp: null,
      refresh: async () => undefined,
      setup: bus.setupSpy,
    }),
  };
});

const KEYS = stepKeys('dictation', DEFAULT_VOICE_KEYS);

function Harness({ active = true, available = true }: { active?: boolean; available?: boolean }): React.JSX.Element {
  const dictation = useOnboardingDictation(active, available, KEYS[0]);
  const phase = dictation.pill === 'listening' || dictation.pill === 'warning'
    ? 'listening'
    : dictation.pill === 'transcribing'
      ? 'transcribing'
      : dictation.emptyTake
        ? 'empty'
        : 'idle';
  return (
    <div>
      <KeyPracticeBody
        step="dictation"
        keys={KEYS}
        done={dictation.dictated}
        available={available}
        phase={phase}
        refusal={dictation.refusal}
      />
      <DictationDemo dictation={dictation} keyLabel="left control" />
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

test('holding Left Control and speaking inserts real dictated text into the input box and appends later takes', async () => {
  await act(async () => { root.render(<Harness />); });

  const status = () => host.querySelector('[role="status"]')?.textContent ?? '';
  const textarea = () => host.querySelector<HTMLTextAreaElement>('textarea')!;

  expect(status()).toContain('Hold left control, say something like "Hey, hello", and let go.');
  expect(textarea().value).toBe('');

  await act(async () => {
    key('keydown', 'ControlLeft', 'Control');
    bus.emitPill('listening');
  });
  expect(bus.gestureSpy).toHaveBeenCalledWith('down');
  expect(status()).toContain('Listening - say something like "Hey, hello"');

  await act(async () => {
    key('keyup', 'ControlLeft', 'Control');
    bus.emitPill('transcribing');
  });
  expect(bus.gestureSpy).toHaveBeenCalledWith('up');
  expect(status()).toContain('Putting your words into the box...');

  await act(async () => {
    bus.emitText('take-1', 'Hey, hello');
    bus.emitText('take-1', 'Hey, hello'); // duplicate takeId ignored
    bus.emitPill('inserted');
  });
  expect(textarea().value).toBe('Hey, hello');
  expect(status()).toBe('Your words landed in the box. Once setup ends, dictation types into any app.');

  await act(async () => {
    key('keydown', 'ControlLeft', 'Control');
    key('keyup', 'ControlLeft', 'Control');
    bus.emitText('take-2', 'How are you');
  });
  expect(textarea().value).toBe('Hey, hello How are you');
});

test('aborts on shortcut combos or pointer click, cancels on Escape or blur, flags empty takes, and cleans up on leave', async () => {
  await act(async () => { root.render(<Harness />); });

  await act(async () => {
    key('keydown', 'ControlLeft', 'Control');
    key('keydown', 'KeyC', 'c');
  });
  expect(bus.gestureSpy).toHaveBeenLastCalledWith('abort');

  await act(async () => {
    key('keydown', 'ControlLeft', 'Control');
    window.dispatchEvent(new Event('pointerdown', { bubbles: true }));
  });
  expect(bus.gestureSpy).toHaveBeenLastCalledWith('abort');

  await act(async () => {
    key('keydown', 'ControlLeft', 'Control');
    window.dispatchEvent(new Event('blur'));
  });
  expect(bus.gestureSpy).toHaveBeenLastCalledWith('cancel');

  await act(async () => {
    key('keydown', 'ControlLeft', 'Control');
    bus.emitPill('transcribing');
  });
  await act(async () => { bus.emitPill(null); });
  expect(host.querySelector('[role="status"]')?.textContent).toContain("Didn't catch any words.");

  await act(async () => { root.render(<Harness active={false} />); });
  expect(bus.gestureSpy).toHaveBeenLastCalledWith('leave');
});

test('offers one-click Allow Microphone recovery when microphone access is missing', async () => {
  bus.setMic('not_granted');
  await act(async () => { root.render(<Harness />); });

  expect(host.querySelector('[role="status"]')?.textContent).toContain('Microphone access is off.');
  const allowBtn = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('Allow Microphone'));
  expect(allowBtn).toBeDefined();
  await act(async () => { allowBtn!.click(); });
  expect(bus.setupSpy).toHaveBeenCalledWith('microphone');
});

test('dictation step shows live VoiceWaveform while listening, renders no dummy composer submit/talk buttons, and expands textarea height as speech grows', async () => {
  await act(async () => { root.render(<Harness />); });

  const form = host.querySelector('form[aria-label="Dictation input"]');
  expect(form).not.toBeNull();
  expect(form!.querySelector('button[type="submit"]')).toBeNull();
  expect(form!.querySelector('button[aria-label="Talk to Exec"]')).toBeNull();

  await act(async () => {
    key('keydown', 'ControlLeft', 'Control');
    bus.emitPill('listening');
  });
  expect(host.querySelector('svg[viewBox="0 0 44 24"]')).not.toBeNull();

  const box = host.querySelector<HTMLTextAreaElement>('textarea')!;
  Object.defineProperty(box, 'scrollHeight', { configurable: true, get: () => 132 });
  await act(async () => {
    key('keyup', 'ControlLeft', 'Control');
    bus.emitText('take-long', 'Keep talking across multiple sentences so the dictation input box grows smoothly to show everything spoken without clipping to one row.');
    bus.emitPill('inserted');
  });
  expect(box.style.height).toBe('132px');
});
