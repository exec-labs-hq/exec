import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VoiceCallPill } from '../VoiceCallPill.js';
import { VoiceCallPillContainer } from '../VoiceCallPillContainer.js';
import { pillErrorSummary, sanitizeVoiceError } from '../../model/voice-error-copy.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const native = vi.hoisted(() => ({
  sync: vi.fn(async (_value: unknown) => undefined),
  action: null as ((action: string) => void) | null,
}));

vi.mock('../../../agents/public.js', () => ({
  useReadyHarnesses: () => ({ items: [] }),
  formatHarnessName: (id: string) => id,
  readLastChatAgent: () => null,
}));

vi.mock('../../../../platform/tauri/companion.js', () => ({
  companionSync: native.sync,
  onCompanionAction: async (handler: (action: string) => void) => {
    native.action = handler;
    return () => undefined;
  },
  onCompanionChoose: async () => () => undefined,
}));

vi.mock('../../../../platform/tauri/voice-project-agent.js', () => ({
  voiceProjectAgentGet: async () => null,
}));

vi.mock('../../../../platform/tauri/harness/personal-identity.js', () => ({
  harnessPersonalIdentityGet: async () => ({ ok: false, code: 'unavailable' }),
  harnessPersonalIdentityUpdate: vi.fn(),
  harnessPersonalDestinationPage: async () => ({ items: [], nextCursor: null }),
}));

describe('Voice Pill error state and recovery controls', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.clearAllMocks();
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    host.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('summarizes offline, dropped, mic permission, and generic errors cleanly', () => {
    expect(sanitizeVoiceError('Exec couldn\u2019t start \u2014 try again')).toBe("Exec couldn't start - try again");
    expect(pillErrorSummary('No internet connection. Check your network and try again.')).toMatchObject({
      headline: 'No internet',
      detail: 'Check network and try again',
      actionLabel: 'Try again',
      opensPermissions: false,
    });
    expect(pillErrorSummary('Voice connection dropped. Check your internet and try again.')).toMatchObject({
      headline: 'Call dropped',
      actionLabel: 'Try again',
    });
    expect(pillErrorSummary('Microphone access is not granted.', 'microphone_permission')).toMatchObject({
      headline: 'Mic access off',
      actionLabel: 'Permissions',
      opensPermissions: true,
    });
  });

  it('renders error headline, detail, Try again, and Dismiss controls on VoiceCallPill', async () => {
    const onRetry = vi.fn();
    const onDismiss = vi.fn();
    await act(async () => {
      root.render(
        <VoiceCallPill
          state="error"
          muted={false}
          destinationLabel="Tasks"
          movesWindow
          callError="No internet connection. Check your network and try again."
          onOpenConsole={() => undefined}
          onRetryVoice={onRetry}
          onDismissError={onDismiss}
          onMuteChange={() => undefined}
          onEnd={() => undefined}
        />,
      );
    });

    expect(host.textContent).toContain('No internet');
    expect(host.querySelector('[data-testid="voice-pill-error-detail"]')?.textContent).toBe('Check network and try again');

    const retryBtn = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Try again');
    const dismissBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Dismiss voice error"]');
    expect(retryBtn).toBeDefined();
    expect(dismissBtn).not.toBeNull();

    await act(async () => {
      retryBtn?.click();
      dismissBtn?.click();
    });
    expect(onRetry).toHaveBeenCalledOnce();
    expect(onDismiss).toHaveBeenCalledOnce();
  });

  it('keeps the floating pill visible on error when Exec Console is unfocused and wires retry/dismiss/auto-clear', async () => {
    vi.useFakeTimers();
    vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    const onRetry = vi.fn();
    const onDismiss = vi.fn();
    const onPermissions = vi.fn();
    const onOpenConsole = vi.fn();

    await act(async () => {
      root.render(
        <VoiceCallPillContainer
          sessionState="error"
          muted={false}
          error={{
            kind: 'voice',
            message: 'No internet connection. Check your network and try again.',
            transient: true,
          }}
          destination={{ kind: 'tasks' }}
          projects={[]}
          open={null}
          openChatAgent={null}
          agentPick={null}
          tasksAgent={{ openTask: null, home: null }}
          lesson={null}
          onStopLesson={() => undefined}
          onChooseDestination={() => undefined}
          onChooseAgent={() => undefined}
          loadModels={async () => []}
          onOpenConsole={onOpenConsole}
          onRetryVoice={onRetry}
          onDismissError={onDismiss}
          onOpenPermissions={onPermissions}
          onMuteChange={() => undefined}
          onEnd={() => undefined}
        />,
      );
    });

    expect(native.sync).toHaveBeenLastCalledWith({
      sessionState: 'error',
      muted: false,
      destination: 'Choose a bot',
      callError: 'No internet connection. Check your network and try again.',
    });

    await act(async () => {
      native.action?.('retry_voice');
    });
    expect(onRetry).toHaveBeenCalledOnce();

    await act(async () => {
      vi.advanceTimersByTime(8_000);
    });
    expect(onDismiss).toHaveBeenCalledOnce();
  });
});
