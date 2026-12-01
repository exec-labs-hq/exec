import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ConsoleOverlayRegion } from '../../../../app/console/composition/ConsoleOverlayRegion.js';
import type { ConsoleCompositionPorts } from '../../../../app/console/composition/model/ports.js';
import { CompanionApp } from '../../../../companion/CompanionApp.js';
import { resetVoiceLeaseForTest, useVoiceUnlock } from '../../../onboarding/runtime/useOnboardingHold.js';
import { useVoiceRuntime, type VoiceRuntime } from '../../hooks/useVoiceRuntime.js';
import { VOICE_NOT_CONFIGURED_MESSAGE } from '../../model/voice-error-copy.js';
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

const NOT_CONFIGURED = { kind: 'voice_not_configured', message: VOICE_NOT_CONFIGURED_MESSAGE, fix_deeplink: 'settings', transient: true };

describe('Self-hosted Gemini notices: mutual exclusion and a dwell that waits for the reader', () => {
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

  it('Left Option then Left Control: the dictation notice replaces the voice notice', async () => {
    await act(async () => { bus.emitCore('error', NOT_CONFIGURED); });
    expect(latestVoice?.status.error?.kind).toBe('voice_not_configured');

    await act(async () => { bus.emitDictation('console', 'not_configured'); bus.emitDictation('companion', 'not_configured'); });
    expect(latestVoice?.status.error).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(PILL_SETTLE_MS); });
    // Only the dictation notice remains in the companion window.
    expect(companionHost.querySelector('[data-testid="dictation-not-configured-pill"]')).not.toBeNull();
    expect(companionHost.textContent).not.toContain('Voice not configured');
  });

  it('Left Control then Left Option: the shell hides the dictation notice, so only the voice notice shows', async () => {
    await act(async () => { bus.emitDictation('companion', 'not_configured'); });
    expect(companionHost.querySelector('[data-testid="dictation-not-configured-pill"]')).not.toBeNull();

    // The shell (not the page) dismisses the dictation notice when voice reports the missing key.
    await act(async () => {
      bus.emitDictation('companion', null);
      bus.emitDictation('console', null);
      bus.emitCore('error', NOT_CONFIGURED);
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(PILL_SETTLE_MS); });
    expect(companionHost.querySelector('[data-testid="dictation-not-configured-pill"]')).toBeNull();
    expect(latestVoice?.status.error?.kind).toBe('voice_not_configured');
    expect(companionHost.textContent).toContain('Voice not configured');
  });

  it('the dictation notice asks the shell to hold its timeout on hover and focus, and to release on leave', async () => {
    await act(async () => { bus.emitDictation('companion', 'not_configured'); });
    const pill = companionHost.querySelector<HTMLElement>('[data-testid="dictation-not-configured-pill"]')!;
    const settings = [...pill.querySelectorAll('button')].find((b) => b.textContent === 'Open Settings')!;

    await act(async () => { pill.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); });
    await act(async () => { settings.focus(); });
    await act(async () => { pill.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body })); });
    // Focus alone still holds: no release until it leaves too.
    expect(bus.dictationActions.filter((a) => a === 'release')).toHaveLength(0);
    expect(bus.dictationActions.filter((a) => a === 'hold')).toHaveLength(1);

    await act(async () => { settings.blur(); });
    expect(bus.dictationActions.at(-1)).toBe('release');

    await act(async () => { pill.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(bus.dictationActions.at(-1)).toBe('dismiss');
  });

  it('the voice notice lasts 8 seconds, waits while the pointer is on it, and Escape dismisses at once', async () => {
    await act(async () => { bus.emitCore('error', NOT_CONFIGURED); });
    expect(latestVoice?.status.error?.kind).toBe('voice_not_configured');
    const pill = (): HTMLElement | null => companionHost.querySelector<HTMLElement>('[role="group"]');
    expect(pill()).not.toBeNull();

    await act(async () => { await vi.advanceTimersByTimeAsync(7_900); });
    expect(latestVoice?.status.error?.kind, 'still readable just before 8 seconds').toBe('voice_not_configured');

    await act(async () => { pill()!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); });
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(latestVoice?.status.error?.kind, 'held while hovered').toBe('voice_not_configured');

    await act(async () => { pill()!.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body })); });
    await act(async () => { await vi.advanceTimersByTimeAsync(7_900); });
    expect(latestVoice?.status.error?.kind, 'a full new dwell after the pointer leaves').toBe('voice_not_configured');
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    expect(latestVoice?.status.error).toBeNull();
  });

  it('Escape on the floating voice notice dismisses it immediately', async () => {
    await act(async () => { bus.emitCore('error', NOT_CONFIGURED); });
    const pill = companionHost.querySelector<HTMLElement>('[role="group"]')!;
    await act(async () => { pill.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(latestVoice?.status.error).toBeNull();
  });
});

const PILL_SETTLE_MS = 400;
