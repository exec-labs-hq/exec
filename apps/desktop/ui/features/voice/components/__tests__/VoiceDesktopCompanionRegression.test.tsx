import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ConsoleOverlayRegion } from '../../../../app/console/composition/ConsoleOverlayRegion.js';
import { resetVoiceLeaseForTest, useVoiceUnlock } from '../../../onboarding/runtime/useOnboardingHold.js';
import type { ErrorPayload, SessionState } from '../../../../platform/tauri/event-contract.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const native = vi.hoisted(() => ({
  sync: vi.fn(async (_state: unknown, _launcher?: boolean) => undefined),
  action: null as ((action: string) => void) | null,
  dockChanged: null as ((payload: { docked: boolean }) => void) | null,
  focused: false,
  pause: vi.fn(async (_paused: boolean, _lease?: number) => undefined),
  openConsole: vi.fn(async () => undefined),
}));

vi.mock('../../../notifications/public.js', () => ({ useNotificationOpener: () => vi.fn() }));
vi.mock('../../../settings/public.js', () => ({
  SettingsOverlay: () => null,
  settingsTabForRoute: () => 'general',
}));
vi.mock('../../../tasks/public.js', () => ({ useBotCreation: () => undefined }));
vi.mock('../../../agents/public.js', () => ({
  HarnessIcon: () => null,
  useReadyHarnesses: () => ({ items: [{ harnessId: 'codex', displayName: 'Codex', capabilities: { modelSelection: 'new_session' }, models: [{ id: 'gpt-5', displayName: 'GPT-5' }] }] }),
  formatHarnessName: (id: string) => id,
  readLastChatAgent: () => null,
}));
vi.mock('../../../../platform/tauri/companion.js', () => ({
  companionSync: native.sync,
  onCompanionAction: async (handler: (action: string) => void) => {
    native.action = handler;
    return () => { native.action = null; };
  },
  onCompanionChoose: async () => () => undefined,
}));
vi.mock('../../../../platform/tauri/events.js', () => ({
  on: async (event: string, handler: (payload: never) => void) => {
    if (event === 'dock:changed') {
      native.dockChanged = handler as unknown as (payload: { docked: boolean }) => void;
      return () => { native.dockChanged = null; };
    }
    return () => undefined;
  },
}));
vi.mock('../../../../platform/tauri/window.js', () => ({
  isWindowFocused: async () => native.focused,
}));
vi.mock('../../../../platform/tauri/voice-settings.js', () => ({
  voiceKeysPause: native.pause,
  savedTalkKeys: () => 'left_option',
  onVoiceSettingsChange: () => () => undefined,
  spokenRepliesEnabled: () => true,
}));
vi.mock('../../../../platform/tauri/voice.js', () => ({
  openExecConsole: native.openConsole,
  endSession: async () => undefined,
}));
vi.mock('../../../../platform/tauri/dictation.js', () => ({
  dictationAct: async () => undefined,
  dictationView: async () => ({ pill: null }),
  onDictationView: async () => () => undefined,
}));
vi.mock('../../../../platform/tauri/voice-project-agent.js', () => ({
  voiceProjectAgentGet: async () => null,
}));
vi.mock('../../../../platform/tauri/harness/personal-identity.js', () => ({
  harnessPersonalIdentityGet: async () => ({ ok: false, code: 'unavailable' }),
  harnessPersonalIdentityUpdate: vi.fn(),
  harnessPersonalDestinationPage: async () => ({ items: [], nextCursor: null }),
}));

interface HarnessProps {
  unlocked?: boolean;
  onboardingOpen?: boolean;
  sessionState: SessionState;
  error?: ErrorPayload | null;
  onStart?: () => Promise<boolean>;
}

function DesktopOverlayHarness({
  unlocked = true,
  onboardingOpen = false,
  sessionState,
  error = null,
  onStart = async () => true,
}: HarnessProps): React.JSX.Element {
  useVoiceUnlock({ accountId: 'user-1', unlocked, onboardingOpen });
  const ports = {
    root: {
      route: 'home',
      routeState: { isSettingsRoute: false },
      currentUser: { id: 'user-1' },
      voiceInputEnabled: true,
      taskRuntimeState: { taskState: { scopeId: 'user-1', tasks: [], nextCursor: null } },
      health: { core: { state: 'healthy' }, audio: { state: 'healthy' } },
      coreUnavailable: false,
      coreRecovering: false,
      coreIncompatible: false,
      voice: {
        status: {
          sessionState,
          muted: false,
          error,
          unavailable: false,
          liveSessionId: sessionState === 'idle' || sessionState === 'error' ? null : 'call-1',
        },
        actions: {
          dismissError: vi.fn(),
          start: onStart,
          end: vi.fn(),
          retry: vi.fn(),
          retryCall: vi.fn(),
          setMuted: vi.fn(),
        },
      },
    },
    shell: { navigate: vi.fn(), navigateExplicitly: vi.fn(), closeSettings: vi.fn(), confirmQuit: vi.fn() },
    lifecycle: { openTaskConversation: vi.fn() },
    workspace: { sidebarOpen: true, showSidePanel: vi.fn() },
    composer: {
      lesson: { progress: null, stop: vi.fn() },
      voiceDestination: {
        destination: { kind: 'tasks' as const },
        sessionAgent: null,
        projects: [],
        open: null,
        openChatAgent: null,
        agentPick: null,
        tasksAgent: { openTask: null, home: { harnessId: 'codex', modelId: 'gpt-5' } },
        chooseDestination: vi.fn(),
        pickAgent: vi.fn(),
        loadModels: async () => [{ id: 'gpt-5', displayName: 'GPT-5' }],
        openRequest: vi.fn(),
      },
    },
  };
  return (
    <>
      <div id="sidebar-voice-dock" />
      <ConsoleOverlayRegion ports={ports as never} />
    </>
  );
}

describe('Desktop VoiceCallPill and corner overlay integration through ConsoleOverlayRegion', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    resetVoiceLeaseForTest();
    vi.clearAllMocks();
    window.localStorage.clear();
    native.focused = false;
    native.action = null;
    native.dockChanged = null;
    vi.spyOn(document, 'hasFocus').mockImplementation(() => native.focused);
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => { root.unmount(); });
    host.remove();
    resetVoiceLeaseForTest();
    vi.restoreAllMocks();
  });

  it('shows VoiceCallPill on the desktop when unfocused, docks in sidebar when focused, and pops back to desktop on blur', async () => {
    await act(async () => {
      root.render(<DesktopOverlayHarness sessionState="idle" />);
    });
    expect(native.sync).toHaveBeenLastCalledWith(null, true);

    await act(async () => {
      root.render(<DesktopOverlayHarness sessionState="listening" />);
    });
    expect(native.sync.mock.lastCall?.[0]).toMatchObject({
      sessionState: 'listening',
      muted: false,
      destination: 'Choose a bot',
    });
    expect(host.querySelector('#sidebar-voice-dock')?.childElementCount).toBe(0);

    native.focused = true;
    await act(async () => {
      native.dockChanged?.({ docked: true });
    });
    expect(host.querySelector('#sidebar-voice-dock')?.childElementCount).toBe(1);
    expect(native.sync).toHaveBeenLastCalledWith(null);

    native.focused = false;
    await act(async () => {
      native.dockChanged?.({ docked: false });
    });
    expect(host.querySelector('#sidebar-voice-dock')?.childElementCount).toBe(0);
    expect(native.sync.mock.lastCall?.[0]).toMatchObject({
      sessionState: 'listening',
      muted: false,
      destination: 'Choose a bot',
    });
  });

  it('clicking the desktop corner overlay transitions directly from idle launcher to live VoiceCallPill without hiding the window', async () => {
    let startCalled = 0;
    const onStart = vi.fn(async () => {
      startCalled += 1;
      await act(async () => {
        root.render(<DesktopOverlayHarness sessionState="handsfree_locked" onStart={onStart} />);
      });
      return true;
    });

    await act(async () => {
      root.render(<DesktopOverlayHarness sessionState="idle" onStart={onStart} />);
    });
    expect(native.sync).toHaveBeenLastCalledWith(null, true);
    native.sync.mockClear();

    await act(async () => {
      native.action?.('start_voice');
    });

    expect(startCalled).toBe(1);
    expect(native.sync.mock.calls.some(([state, launcher]) => state === null && !launcher)).toBe(false);
    expect(native.sync.mock.lastCall?.[0]).toMatchObject({
      sessionState: 'handsfree_locked',
      muted: false,
      destination: 'Choose a bot',
    });
  });

  it('shows the desktop error pill when a call fails while Exec Console is unfocused', async () => {
    await act(async () => {
      root.render(
        <DesktopOverlayHarness
          sessionState="error"
          error={{ kind: 'microphone_permission', message: 'Microphone access is off.', transient: false }}
        />,
      );
    });

    expect(native.sync.mock.lastCall?.[0]).toMatchObject({
      sessionState: 'error',
    });
  });

  it('suppresses both launcher and live desktop VoiceCallPill while onboarding is active', async () => {
    await act(async () => {
      root.render(<DesktopOverlayHarness unlocked={false} onboardingOpen sessionState="listening" />);
    });

    expect(native.sync).toHaveBeenLastCalledWith(null);
  });
});
