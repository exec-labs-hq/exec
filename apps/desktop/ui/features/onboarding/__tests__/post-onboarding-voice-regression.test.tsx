import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { useVoiceConversationBinding } from '../../voice/runtime/useVoiceConversationBinding.js';
import { useOnboardingActive, useVoiceUnlocked } from '../runtime/active.js';
import { resetVoiceLeaseForTest, useVoiceUnlock } from '../runtime/useOnboardingHold.js';

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);

const ipc = vi.hoisted(() => ({
  bindVoice: vi.fn<() => Promise<void>>(() => Promise.resolve()),
  releaseVoice: vi.fn<() => Promise<void>>(() => Promise.resolve()),
  endSession: vi.fn<() => Promise<void>>(() => Promise.resolve()),
  dictationAct: vi.fn<() => Promise<void>>(() => Promise.resolve()),
  pauseVoice: vi.fn<(paused: boolean, lease?: number) => Promise<void>>(() => Promise.resolve()),
}));

vi.mock('../../../platform/tauri/voice.js', () => ({
  bindVoiceConversation: ipc.bindVoice,
  releaseVoiceInput: ipc.releaseVoice,
  endSession: ipc.endSession,
}));
vi.mock('../../../platform/tauri/dictation.js', () => ({
  dictationAct: ipc.dictationAct,
}));
vi.mock('../../../platform/tauri/voice-settings.js', () => ({
  voiceKeysPause: ipc.pauseVoice,
}));

function ConsoleHarness({
  accountId,
  onboardingOpen,
  unlocked,
}: {
  accountId: string | null;
  onboardingOpen: boolean;
  unlocked: boolean;
}): React.JSX.Element {
  useVoiceUnlock({ accountId, unlocked, onboardingOpen });
  const onboarding = useOnboardingActive();
  const voiceUnlocked = useVoiceUnlocked();

  useVoiceConversationBinding({
    activeThread: null,
    callActive: false,
    composerOwnerTab: null,
    conversationRetry: 0,
    coreState: 'healthy',
    refresh: () => Promise.resolve([]),
    setConversationSyncFailed: () => undefined,
    voiceInputEnabled: voiceUnlocked && !onboarding,
  });

  return <div data-unlocked={String(voiceUnlocked)} data-onboarding={String(onboarding)} />;
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  resetVoiceLeaseForTest();
  ipc.bindVoice.mockClear();
  ipc.releaseVoice.mockClear();
  ipc.endSession.mockClear();
  ipc.dictationAct.mockClear();
  ipc.pauseVoice.mockReset();
  ipc.pauseVoice.mockImplementation(() => Promise.resolve());
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => { root.unmount(); });
  host.remove();
  resetVoiceLeaseForTest();
});

test('useVoiceUnlocked stays false until native voice_keys_pause(false, lease) resolves so Voice Pill sync cannot race a locked host', async () => {
  const gate = Promise.withResolvers<void>();
  ipc.pauseVoice.mockImplementation((paused) => (paused ? Promise.resolve() : gate.promise));

  await act(async () => {
    root.render(<ConsoleHarness accountId="user-1" onboardingOpen={false} unlocked />);
  });

  expect(host.firstElementChild?.getAttribute('data-unlocked')).toBe('false');
  expect(ipc.bindVoice).not.toHaveBeenCalled();

  await act(async () => {
    gate.resolve();
    await gate.promise;
  });

  expect(host.firstElementChild?.getAttribute('data-unlocked')).toBe('true');
  expect(ipc.bindVoice).toHaveBeenCalledWith(null);
});

test('closing onboarding onto Home re-binds live voice even when Home route/tab keys did not change', async () => {
  await act(async () => {
    root.render(<ConsoleHarness accountId="user-1" onboardingOpen unlocked={false} />);
  });
  ipc.bindVoice.mockClear();

  await act(async () => {
    root.render(<ConsoleHarness accountId="user-1" onboardingOpen={false} unlocked />);
  });

  expect(ipc.bindVoice).toHaveBeenCalledWith(null);
});
