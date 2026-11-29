import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { setLogTransportForTests, type ForwardedEvent } from '../../../platform/logging/transport.js';

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);

interface FakeClerkUser {
  id: string;
  firstName: string | null;
  fullName: string | null;
  primaryEmailAddress: { emailAddress: string } | null;
  hasImage: boolean;
  imageUrl: string;
}

const pause = vi.hoisted(() => vi.fn<(paused: boolean, lease?: number) => Promise<void>>());
const endSession = vi.hoisted(() => vi.fn<() => Promise<void>>());
const dictationAct = vi.hoisted(() => vi.fn<(action: 'dismiss' | 'retry') => Promise<void>>());
const clerk = vi.hoisted(() => ({ user: null as FakeClerkUser | null }));

vi.mock('../../../platform/tauri/voice-settings.js', () => ({ voiceKeysPause: pause }));
vi.mock('../../../platform/tauri/voice.js', () => ({ endSession }));
vi.mock('../../../platform/tauri/dictation.js', () => ({ dictationAct }));
vi.mock('@clerk/react', () => ({
  useUser: () => ({ isLoaded: true, isSignedIn: clerk.user !== null, user: clerk.user }),
}));
vi.mock('../screens/OnboardingScreen.js', () => ({
  OnboardingScreen: ({ onClose }: { onClose: () => void }) => (
    <button type="button" data-testid="finish-onboarding" onClick={onClose}>
      Finish
    </button>
  ),
}));

import { OnboardingGate } from '../components/OnboardingGate.js';
import { useOnboardingActive, useVoiceUnlocked } from '../public.js';
import { resetVoiceLeaseForTest, useOnboardingHold } from '../runtime/useOnboardingHold.js';

let host: HTMLDivElement;
let root: Root;
const onBotCreated = vi.fn();

const pausedFirstArgs = (): boolean[] => pause.mock.calls.map(([paused]) => paused);
const pauseCalls = (): Array<[boolean, number | undefined]> =>
  pause.mock.calls.map(([paused, lease]) => [paused, lease]);

function makeUser(id: string): FakeClerkUser {
  return {
    id,
    firstName: 'Maya',
    fullName: 'Maya Lin',
    primaryEmailAddress: { emailAddress: 'maya@example.com' },
    hasImage: false,
    imageUrl: '',
  };
}

function Probe({ open }: { open: boolean }): React.JSX.Element {
  useOnboardingHold(open);
  return <output>{String(useOnboardingActive())}</output>;
}

function GateProbe(): React.JSX.Element {
  return (
    <>
      <OnboardingGate onBotCreated={onBotCreated} />
      <output data-testid="onboarding-active">{String(useOnboardingActive())}</output>
      <output data-testid="voice-unlocked">{String(useVoiceUnlocked())}</output>
    </>
  );
}

beforeEach(() => {
  vi.stubEnv('VITE_EXEC_FORCE_ONBOARDING', 'false');
  window.localStorage.clear();
  clerk.user = null;
  onBotCreated.mockReset();
  pause.mockReset();
  pause.mockResolvedValue(undefined);
  endSession.mockReset();
  endSession.mockResolvedValue(undefined);
  dictationAct.mockReset();
  dictationAct.mockResolvedValue(undefined);
  resetVoiceLeaseForTest();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  host.remove();
  window.localStorage.clear();
  resetVoiceLeaseForTest();
  vi.unstubAllEnvs();
});

test('holds voice keys and flags overlays while open, and keeps voice locked if unmounted unfinished', async () => {
  await act(async () => root.render(<Probe open />));
  expect(pausedFirstArgs()).toContain(true);
  expect(pausedFirstArgs()).not.toContain(false);
  expect(host.textContent).toBe('true');

  pause.mockClear();
  await act(async () => root.unmount());
  expect(pausedFirstArgs()).toContain(true);
  expect(pausedFirstArgs()).not.toContain(false);
});

test('a closed gate unlocks voice keys on mount and re-locks them on unmount', async () => {
  await act(async () => root.render(<Probe open={false} />));
  expect(pausedFirstArgs()).toContain(false);
  expect(host.textContent).toBe('false');

  pause.mockClear();
  await act(async () => root.unmount());
  expect(pausedFirstArgs()).toContain(true);
});

test('closing without unmounting unlocks and clears the flag, then unmounting re-locks', async () => {
  await act(async () => root.render(<Probe open />));
  await act(async () => root.render(<Probe open={false} />));
  expect(pausedFirstArgs().at(-1)).toBe(false);
  expect(host.textContent).toBe('false');

  pause.mockClear();
  await act(async () => root.unmount());
  expect(pausedFirstArgs()).toContain(true);
});

test('OnboardingGate never unlocks voice while signed out across mount and unmount', async () => {
  clerk.user = null;
  await act(async () => root.render(<GateProbe />));
  expect(pausedFirstArgs()).not.toContain(false);
  expect(host.querySelector('[data-testid="onboarding-active"]')?.textContent).toBe('false');
  expect(host.querySelector('[data-testid="voice-unlocked"]')?.textContent).toBe('false');

  await act(async () => root.unmount());
  expect(pausedFirstArgs()).not.toContain(false);
});

test('OnboardingGate keeps onboarding active and voice locked for an unfinished user, including on unmount', async () => {
  clerk.user = makeUser('acct-unfinished');
  await act(async () => root.render(<GateProbe />));
  expect(host.querySelector('[data-testid="onboarding-active"]')?.textContent).toBe('true');
  expect(host.querySelector('[data-testid="voice-unlocked"]')?.textContent).toBe('false');
  expect(pauseCalls()).toEqual([[true, 1]]);
  expect(endSession).toHaveBeenCalledTimes(1);
  expect(dictationAct).toHaveBeenCalledWith('dismiss');

  pause.mockClear();
  await act(async () => root.unmount());
  expect(pauseCalls()).toEqual([[true, 1]]);
});

test('OnboardingGate unlocks voice for a finished user (and after forced onboarding) and re-locks on sign-out or unmount', async () => {
  vi.stubEnv('VITE_EXEC_FORCE_ONBOARDING', 'true');
  window.localStorage.setItem('exec.onboarding.v1:acct-done', 'done');
  clerk.user = makeUser('acct-done');
  await act(async () => root.render(<GateProbe />));
  expect(host.querySelector('[data-testid="onboarding-active"]')?.textContent).toBe('true');
  expect(host.querySelector('[data-testid="voice-unlocked"]')?.textContent).toBe('false');
  expect(pauseCalls()).toEqual([[true, 1]]);

  const finishBtn = host.querySelector<HTMLButtonElement>('[data-testid="finish-onboarding"]');
  expect(finishBtn).not.toBeNull();
  pause.mockClear();
  await act(async () => {
    finishBtn?.click();
  });
  expect(host.querySelector('[data-testid="onboarding-active"]')?.textContent).toBe('false');
  expect(host.querySelector('[data-testid="voice-unlocked"]')?.textContent).toBe('true');
  expect(pauseCalls()).toEqual([[false, 1]]);

  pause.mockClear();
  endSession.mockClear();
  clerk.user = null;
  await act(async () => root.render(<GateProbe />));
  expect(host.querySelector('[data-testid="voice-unlocked"]')?.textContent).toBe('false');
  expect(pauseCalls()).toEqual([[true, 1]]);
  expect(endSession).toHaveBeenCalledTimes(1);
});

test('account switch serializes monotonic leases for finished->unfinished and finished->finished', async () => {
  window.localStorage.setItem('exec.onboarding.v1:user-a', 'done');
  window.localStorage.setItem('exec.onboarding.v1:user-c', 'done');

  const firstUnlock = Promise.withResolvers<void>();
  const order: Array<[boolean, number | undefined]> = [];
  pause.mockImplementationOnce((paused, lease) => {
    order.push([paused, lease]);
    return firstUnlock.promise;
  });
  pause.mockImplementation((paused, lease) => {
    order.push([paused, lease]);
    return Promise.resolve();
  });

  clerk.user = makeUser('user-a');
  await act(async () => root.render(<GateProbe />));
  expect(order).toEqual([[false, 1]]);

  // Switch user-a (finished) -> user-b (unfinished) while user-a's unlock IPC is still in flight.
  clerk.user = makeUser('user-b');
  await act(async () => root.render(<GateProbe />));
  expect(host.querySelector('[data-testid="onboarding-active"]')?.textContent).toBe('true');
  expect(host.querySelector('[data-testid="voice-unlocked"]')?.textContent).toBe('false');
  // Queued behind the in-flight lease-1 unlock until it settles.
  expect(order).toEqual([[false, 1]]);

  await act(async () => {
    firstUnlock.resolve();
  });
  expect(order).toEqual([
    [false, 1],
    [true, 1],
    [true, 2],
  ]);

  // Switch user-b (unfinished) -> user-a (finished) -> user-c (finished).
  order.length = 0;
  clerk.user = makeUser('user-a');
  await act(async () => root.render(<GateProbe />));
  clerk.user = makeUser('user-c');
  await act(async () => root.render(<GateProbe />));
  expect(host.querySelector('[data-testid="onboarding-active"]')?.textContent).toBe('false');
  expect(host.querySelector('[data-testid="voice-unlocked"]')?.textContent).toBe('true');
  expect(order).toEqual([
    [true, 2],
    [false, 3],
    [true, 3],
    [false, 4],
  ]);
});

test('pagehide locks best-effort, focus re-confirms unlock, and IPC failure logs closed warn without message leak', async () => {
  const forwarded: ForwardedEvent[] = [];
  const restoreLog = setLogTransportForTests((event) => forwarded.push(event));
  try {
    window.localStorage.setItem('exec.onboarding.v1:acct-live', 'done');
    clerk.user = makeUser('acct-live');
    await act(async () => root.render(<GateProbe />));
    expect(pauseCalls()).toEqual([[false, 1]]);

    pause.mockClear();
    pause.mockRejectedValueOnce(new Error('sensitive-path-/Users/maya/secret'));
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(pauseCalls()).toEqual([[false, 1]]);
    expect(forwarded).toHaveLength(1);
    expect(forwarded[0]?.level).toBe('warn');
    expect(forwarded[0]?.message).toBe('voice lock could not be updated');
    expect(JSON.stringify(forwarded[0])).not.toContain('sensitive-path');

    pause.mockClear();
    window.dispatchEvent(new PageTransitionEvent('pagehide'));
    expect(pauseCalls()).toEqual([[true, 1]]);
  } finally {
    restoreLog();
  }
});
