import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ConsoleOverlayRegion } from '../../../../app/console/composition/ConsoleOverlayRegion.js';
import type { ConsoleCompositionPorts } from '../../../../app/console/composition/model/ports.js';
import { CompanionApp } from '../../../../companion/CompanionApp.js';
import { resetVoiceLeaseForTest, useVoiceUnlock } from '../../../onboarding/runtime/useOnboardingHold.js';
import { useVoiceRuntime, type VoiceRuntime } from '../../hooks/useVoiceRuntime.js';
import type { CompanionState } from '../../../../platform/tauri/companion.js';
import type { DictationAction, DictationPillName, DictationView } from '../../../../platform/tauri/dictation.js';

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);

type Target = 'console' | 'companion';

const bus = vi.hoisted(() => {
  const coreListeners = new Map<string, Set<(payload: unknown) => void>>();
  const dictationListeners: Record<Target, Set<(view: DictationView) => void>> = {
    console: new Set(),
    companion: new Set(),
  };
  return {
    currentTarget: 'console' as Target,
    focused: false,
    companionStateValue: null as CompanionState | null,
    companionStateListener: null as ((state: CompanionState | null) => void) | null,
    companionActionListener: null as ((action: string) => void) | null,
    dictationViews: { console: { pill: null } as DictationView, companion: { pill: null } as DictationView },
    syncCalls: [] as Array<[CompanionState | null, boolean]>,
    dictationActions: [] as DictationAction[],
    coreListeners,
    dictationListeners,
    emitCore(event: string, payload: unknown): void {
      for (const listener of coreListeners.get(event) ?? []) listener(payload);
    },
    emitDictation(target: Target, pill: DictationPillName | null): void {
      this.dictationViews[target] = { pill };
      for (const listener of dictationListeners[target]) listener({ pill });
    },
    reset(): void {
      this.currentTarget = 'console';
      this.focused = false;
      this.companionStateValue = null;
      this.companionStateListener = null;
      this.companionActionListener = null;
      this.dictationViews = { console: { pill: null }, companion: { pill: null } };
      this.syncCalls = [];
      this.dictationActions = [];
      coreListeners.clear();
      dictationListeners.console.clear();
      dictationListeners.companion.clear();
    },
  };
});

vi.mock('../../../notifications/public.js', () => ({ useNotificationOpener: () => vi.fn() }));
vi.mock('../../../settings/public.js', () => ({ SettingsOverlay: () => null, settingsTabForRoute: () => 'general' }));
vi.mock('../../../tasks/public.js', () => ({ useBotCreation: () => undefined }));
vi.mock('../../../agents/public.js', () => ({
  HarnessIcon: () => null,
  useReadyHarnesses: () => ({ items: [{ harnessId: 'codex', displayName: 'Codex', capabilities: { modelSelection: 'new_session' }, models: [{ id: 'gpt-5', displayName: 'GPT-5' }] }] }),
  formatHarnessName: (id: string) => id,
  readLastChatAgent: () => null,
}));
vi.mock('../../../../platform/tauri/events.js', () => ({
  on: async (event: string, handler: (payload: never) => void) => {
    let set = bus.coreListeners.get(event);
    if (!set) { set = new Set(); bus.coreListeners.set(event, set); }
    const fn = handler as (payload: unknown) => void;
    set.add(fn);
    return () => { set?.delete(fn); };
  },
}));
vi.mock('../../../../platform/tauri/companion.js', () => ({
  companionSync: async (state: CompanionState | null, launcher = false) => {
    bus.companionStateValue = state;
    bus.syncCalls.push([state, launcher]);
    bus.companionStateListener?.(state);
  },
  companionCorner: async () => 'bottom-right',
  companionDrag: async () => undefined,
  companionDragFeedback: async () => ({ revision: 0, dragging: false }),
  onCompanionDragFeedback: async () => () => undefined,
  onCompanionCorner: async () => () => undefined,
  companionState: async () => bus.companionStateValue,
  companionAct: async (action: string) => { bus.companionActionListener?.(action); },
  companionMenu: async () => 'below',
  companionMenuSide: async () => 'below',
  companionChoose: async () => undefined,
  onCompanionDismiss: async () => () => undefined,
  onCompanionState: async (handler: (state: CompanionState | null) => void) => {
    bus.companionStateListener = handler;
    return () => { if (bus.companionStateListener === handler) bus.companionStateListener = null; };
  },
  onCompanionAction: async (handler: (action: string) => void) => {
    bus.companionActionListener = handler;
    return () => { if (bus.companionActionListener === handler) bus.companionActionListener = null; };
  },
  onCompanionChoose: async () => () => undefined,
}));
vi.mock('../../../../platform/tauri/dictation.js', () => ({
  dictationAct: async (action: DictationAction) => {
    bus.dictationActions.push(action);
    if (action === 'dismiss') {
      bus.emitDictation('console', null);
      bus.emitDictation('companion', null);
    }
  },
  dictationView: async () => bus.dictationViews[bus.currentTarget],
  onDictationView: async (handler: (view: DictationView) => void) => {
    const target = bus.currentTarget;
    bus.dictationListeners[target].add(handler);
    return () => { bus.dictationListeners[target].delete(handler); };
  },
}));
vi.mock('../../../../platform/tauri/window.js', () => ({ isWindowFocused: async () => bus.focused }));
vi.mock('../../../../platform/tauri/state.js', () => ({ getState: async () => ({ state: null, error: null, muted: false }) }));
vi.mock('../../../../platform/tauri/voice.js', () => ({
  bindVoiceConversation: vi.fn(async () => undefined),
  cancel: vi.fn(async () => undefined),
  endSession: vi.fn(async () => undefined),
  openExecConsole: vi.fn(async () => undefined),
  releaseVoiceInput: vi.fn(async () => undefined),
  retryVoice: vi.fn(async () => undefined),
  setVoiceMuted: vi.fn(async () => undefined),
  wake: vi.fn(async () => undefined),
}));
vi.mock('../../../../platform/tauri/voice-settings.js', () => ({
  voiceSettingsGet: async () => ({}),
  voiceKeysPause: vi.fn(async () => undefined),
  savedTalkKeys: () => 'left_option',
  onVoiceSettingsChange: () => () => undefined,
  spokenRepliesEnabled: () => true,
}));
vi.mock('../../../../platform/tauri/voice-project-agent.js', () => ({ voiceProjectAgentGet: async () => null }));
vi.mock('../../../../platform/tauri/harness/personal-identity.js', () => ({
  harnessPersonalIdentityGet: async () => ({ ok: false, code: 'unavailable' }),
  harnessPersonalIdentityUpdate: vi.fn(),
  harnessPersonalDestinationPage: async () => ({ items: [], nextCursor: null }),
}));

let latestVoice: VoiceRuntime | null = null;
const navigateSpy = vi.fn();

function ConsoleSurface({ onboarding = false }: { onboarding?: boolean }): React.JSX.Element {
  useVoiceUnlock({ accountId: 'user-1', unlocked: !onboarding, onboardingOpen: onboarding });
  const voice = useVoiceRuntime({ onLiveSession: () => undefined });
  latestVoice = voice;
  // Partial mock satisfies ConsoleOverlayRegion's subset of ConsoleCompositionPorts.
  const ports = {
    root: {
      route: 'home', routeState: { isSettingsRoute: false }, currentUser: { id: 'user-1' }, voiceInputEnabled: true,
      taskRuntimeState: { taskState: { scopeId: 'user-1', tasks: [], nextCursor: null } },
      health: { core: { state: 'healthy' }, audio: { state: 'healthy' } },
      coreUnavailable: false, coreRecovering: false, coreIncompatible: false, voice,
    },
    shell: { navigate: navigateSpy, navigateExplicitly: vi.fn(), closeSettings: vi.fn(), confirmQuit: vi.fn() },
    lifecycle: { openTaskConversation: vi.fn() },
    workspace: { sidebarOpen: true, showSidePanel: vi.fn() },
    composer: {
      lesson: { progress: null, stop: vi.fn() },
      voiceDestination: {
        destination: { kind: 'tasks' as const }, sessionAgent: null, projects: [], open: null, openChatAgent: null, agentPick: null,
        tasksAgent: { openTask: null, home: { harnessId: 'codex', modelId: 'gpt-5' } },
        chooseDestination: vi.fn(), pickAgent: vi.fn(), loadModels: async () => [{ id: 'gpt-5', displayName: 'GPT-5' }], openRequest: vi.fn(),
      },
    },
  } as unknown as ConsoleCompositionPorts;
  return (<><div id="sidebar-voice-dock" /><ConsoleOverlayRegion ports={ports} /></>);
}

describe('Dictation & screen-context error ownership across Console and Companion', () => {
  let consoleHost: HTMLDivElement;
  let companionHost: HTMLDivElement;
  let consoleRoot: Root;
  let companionRoot: Root;

  beforeEach(async () => {
    vi.useFakeTimers();
    resetVoiceLeaseForTest();
    bus.reset();
    navigateSpy.mockReset();
    latestVoice = null;
    window.localStorage.clear();
    vi.spyOn(document, 'hasFocus').mockImplementation(() => bus.focused);
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    consoleHost = document.createElement('div');
    companionHost = document.createElement('div');
    document.body.append(consoleHost, companionHost);
    consoleRoot = createRoot(consoleHost);
    companionRoot = createRoot(companionHost);
    bus.currentTarget = 'console';
    await act(async () => { consoleRoot.render(<ConsoleSurface />); });
    bus.currentTarget = 'companion';
    await act(async () => { companionRoot.render(<CompanionApp />); });
    await act(async () => { await Promise.resolve(); });
  });

  afterEach(async () => {
    await act(async () => { companionRoot.unmount(); consoleRoot.unmount(); });
    companionHost.remove();
    consoleHost.remove();
    resetVoiceLeaseForTest();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('keeps launcher available across 220ms and 20s retry expiry on corner dictation_failed, then handles dismiss, new hold, and voice takeover', async () => {
    expect(bus.syncCalls.at(-1)).toEqual([null, true]);
    bus.syncCalls.length = 0;

    await act(async () => {
      bus.emitDictation('companion', 'failed');
      bus.emitCore('error', { kind: 'dictation_failed', message: 'Dictation took too long. Try again.', transient: true });
    });
    expect(latestVoice?.status.unavailable).toBe(false);
    expect(bus.syncCalls.every(([, launcher]) => launcher)).toBe(true);
    expect(document.body.querySelector('[data-exec-toast]')).toBeNull();
    expect(companionHost.querySelector('button[aria-label="Try dictation again"]')).not.toBeNull();

    await act(async () => { await vi.advanceTimersByTimeAsync(220); });
    expect(bus.syncCalls.every(([, launcher]) => launcher)).toBe(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
      bus.emitDictation('companion', 'failed_expired');
    });
    expect(latestVoice?.status.unavailable).toBe(false);
    expect(companionHost.querySelector('button[aria-label="Dismiss dictation error"]')).not.toBeNull();

    await act(async () => { bus.emitDictation('console', null); bus.emitDictation('companion', 'listening'); });
    expect(latestVoice?.status.error).toBeNull();
    expect(companionHost.querySelector('[role="status"]')?.textContent).toContain('Dictating');

    await act(async () => {
      bus.emitDictation('companion', 'failed_expired');
      bus.emitCore('error', { kind: 'dictation_failed', message: 'Dictation took too long. Try again.', transient: true });
    });
    await act(async () => { companionHost.querySelector<HTMLButtonElement>('button[aria-label="Dismiss dictation error"]')?.click(); });
    expect(bus.dictationActions).toContain('dismiss');
    expect(latestVoice?.status.error).toBeNull();
    expect(companionHost.querySelector('button[aria-label="Start voice"]')).not.toBeNull();

    await act(async () => {
      bus.emitDictation('companion', 'failed');
      bus.emitCore('error', { kind: 'dictation_failed', message: 'Dictation took too long. Try again.', transient: true });
    });
    await act(async () => {
      bus.emitDictation('companion', null);
      bus.emitCore('state:changed', { state: 'listening', mode: 'hands_free', session_id: 'call-1' });
    });
    expect(latestVoice?.status.error).toBeNull();
    expect(companionHost.querySelector('[role="group"]')?.getAttribute('aria-label')).toContain('Voice call');
  });

  it('surfaces Reason::Mic dictation_failed via Open Permissions outside onboarding and suppresses it during onboarding', async () => {
    await act(async () => {
      bus.emitDictation('companion', 'failed');
      bus.emitCore('error', { kind: 'dictation_failed', message: "Exec couldn't use your microphone. Check it in Settings, then try again.", fix_deeplink: 'perms', transient: true });
    });
    const openPerms = [...document.body.querySelectorAll<HTMLButtonElement>('[data-exec-toast] button')].find((b) => b.textContent === 'Open Permissions');
    expect(openPerms).toBeDefined();
    await act(async () => { openPerms?.click(); });
    expect(navigateSpy).toHaveBeenCalledWith('perms');

    bus.currentTarget = 'console';
    await act(async () => { consoleRoot.render(<ConsoleSurface onboarding />); });
    await act(async () => {
      bus.emitCore('error', { kind: 'dictation_failed', message: "Exec couldn't use your microphone. Check it in Settings, then try again.", fix_deeplink: 'perms', transient: true });
    });
    expect(document.body.querySelector('[data-exec-toast]')).toBeNull();
  });

  it('surfaces screen_context_failed during on_call without interrupting the call and retries dictation_copy_failed', async () => {
    await act(async () => { bus.emitCore('state:changed', { state: 'on_call', mode: 'hands_free', session_id: 'call-live' }); });
    await act(async () => {
      bus.emitCore('error', { kind: 'screen_context_failed', message: 'Allow Screen Recording to share your screen.', fix_deeplink: 'perms', transient: false });
    });
    expect(latestVoice?.status.unavailable).toBe(false);
    expect(document.body.textContent).toContain('Allow Screen Recording to share your screen.');
    const screenButtons = [...document.body.querySelectorAll('[data-exec-toast] button')];
    expect(screenButtons.some((b) => b.textContent === 'Try again')).toBe(false);
    expect(screenButtons.some((b) => b.textContent === 'Open Permissions')).toBe(true);

    await act(async () => { bus.emitCore('perms:changed', { microphone: 'granted', screenRecording: 'granted' }); });
    expect(latestVoice?.status.error).toBeNull();

    await act(async () => {
      bus.emitCore('error', { kind: 'dictation_copy_failed', message: "Exec couldn't copy that. Try again.", transient: true });
    });
    expect(latestVoice?.status.unavailable).toBe(false);
    expect(document.body.textContent).toContain('Dictation needs attention');
    const retryCopy = [...document.body.querySelectorAll<HTMLButtonElement>('[data-exec-toast] button')].find((b) => b.textContent === 'Try again');
    expect(retryCopy).toBeDefined();
    await act(async () => { retryCopy?.click(); });
    expect(bus.dictationActions).toContain('copy');
  });
});
