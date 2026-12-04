import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ConsoleOverlayRegion } from '../../../../app/console/composition/ConsoleOverlayRegion.js';
import type { ConsoleCompositionPorts } from '../../../../app/console/composition/model/ports.js';
import { CompanionApp, PILL_EXIT_MS } from '../../../../companion/CompanionApp.js';
import type { CompanionState } from '../../../../platform/tauri/companion.js';
import type { DictationAction, DictationView } from '../../../../platform/tauri/dictation.js';
import type { ErrorPayload, SessionState } from '../../../../platform/tauri/event-contract.js';
import { pillErrorSummary, VOICE_NOT_CONFIGURED_MESSAGE } from '../../model/voice-error-copy.js';
import { DictationDock } from '../DictationDock.js';
import { VoiceCallPill } from '../VoiceCallPill.js';
import { VoiceErrorGate } from '../VoiceErrorGate.js';

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);

const native = vi.hoisted(() => {
  const companionListeners = new Set<(state: CompanionState | null) => void>();
  const dictationListeners = new Set<(view: DictationView) => void>();
  return {
    focused: true, companionCurrent: null as CompanionState | null, dictationCurrent: { pill: null } as DictationView,
    companionSync: vi.fn(async (state: CompanionState | null, _launcher?: boolean) => { native.companionCurrent = state; companionListeners.forEach((fn) => fn(state)); }),
    companionAct: vi.fn(async (action: string) => { native.onConsoleCompanionAction?.(action); }),
    dictationAct: vi.fn(async (_action: DictationAction) => undefined),
    openConsole: vi.fn(async () => undefined),
    onConsoleCompanionAction: null as ((action: string) => void) | null,
    onDockChanged: null as ((payload: { docked: boolean }) => void) | null,
    subscribeCompanion: (fn: (state: CompanionState | null) => void) => { companionListeners.add(fn); return () => { companionListeners.delete(fn); }; },
    subscribeDictation: (fn: (view: DictationView) => void) => { dictationListeners.add(fn); return () => { dictationListeners.delete(fn); }; },
    emitDictation: (view: DictationView) => { native.dictationCurrent = view; dictationListeners.forEach((fn) => fn(view)); },
    reset() {
      companionListeners.clear(); dictationListeners.clear(); native.focused = true;
      native.companionCurrent = null; native.dictationCurrent = { pill: null }; native.onConsoleCompanionAction = null; native.onDockChanged = null;
    },
  };
});

vi.mock('../../../onboarding/public.js', () => ({ useOnboardingActive: () => false, useVoiceUnlocked: () => true }));
vi.mock('../../../notifications/public.js', () => ({ useNotificationOpener: () => vi.fn() }));
vi.mock('../../../settings/public.js', async () => ({
  ...(await import('../../../settings/model/routes.js')), SettingsOverlay: () => null,
}));
vi.mock('../../../tasks/public.js', () => ({ useBotCreation: () => undefined }));
vi.mock('../../../agents/public.js', () => ({
  HarnessIcon: () => null, useReadyHarnesses: () => ({ items: [] }), formatHarnessName: (id: string) => id, readLastChatAgent: () => null,
}));
vi.mock('../../../../platform/tauri/companion.js', () => ({
  companionSync: native.companionSync, companionState: async () => native.companionCurrent, companionAct: native.companionAct,
  companionCorner: async () => 'bottom-right', companionDrag: async () => undefined, companionDragFeedback: async () => ({ revision: 0, dragging: false }),
  companionMenu: async () => 'above', companionMenuSide: async () => 'above', companionChoose: async () => undefined,
  onCompanionCorner: async () => () => undefined, onCompanionDragFeedback: async () => () => undefined,
  onCompanionDismiss: async () => () => undefined, onCompanionChoose: async () => () => undefined,
  onCompanionState: async (handler: (state: CompanionState | null) => void) => native.subscribeCompanion(handler),
  onCompanionAction: async (handler: (action: string) => void) => { native.onConsoleCompanionAction = handler; return () => { native.onConsoleCompanionAction = null; }; },
}));
vi.mock('../../../../platform/tauri/dictation.js', () => ({
  dictationAct: native.dictationAct, dictationView: async () => native.dictationCurrent,
  onDictationView: async (handler: (view: DictationView) => void) => native.subscribeDictation(handler),
}));
vi.mock('../../../../platform/tauri/events.js', () => ({
  on: async (event: string, handler: (payload: never) => void) => {
    if (event !== 'dock:changed') return () => undefined;
    native.onDockChanged = handler as unknown as (payload: { docked: boolean }) => void;
    return () => { native.onDockChanged = null; };
  },
}));
vi.mock('../../../../platform/tauri/window.js', () => ({ isWindowFocused: async () => native.focused }));
vi.mock('../../../../platform/tauri/voice.js', () => ({ openExecConsole: native.openConsole, endSession: async () => undefined }));
vi.mock('../../../../platform/tauri/voice-settings.js', () => ({
  savedTalkKeys: () => 'left_option', onVoiceSettingsChange: () => () => undefined, spokenRepliesEnabled: () => true,
}));
vi.mock('../../../../platform/tauri/voice-project-agent.js', () => ({ voiceProjectAgentGet: async () => null }));
vi.mock('../../../../platform/tauri/harness/personal-identity.js', () => ({
  harnessPersonalIdentityGet: async () => ({ ok: false, code: 'unavailable' }),
  harnessPersonalIdentityUpdate: vi.fn(), harnessPersonalDestinationPage: async () => ({ items: [], nextCursor: null }),
}));

function OverlayHarness({
  sessionState = 'idle', error = null, sidebarOpen = true, onExpandSidebar = vi.fn(), onOpenRequest = vi.fn(), onNavigate, onDismissError,
}: {
  sessionState?: SessionState; error?: ErrorPayload | null; sidebarOpen?: boolean;
  onExpandSidebar?: () => void; onOpenRequest?: () => void; onNavigate: (route: string) => void; onDismissError: () => void;
}): React.JSX.Element {
  const ports: ConsoleCompositionPorts = {
    root: {
      route: 'home', routeState: { isSettingsRoute: false }, currentUser: { id: 'user_osslocal' }, voiceInputEnabled: true,
      taskRuntimeState: { taskState: { scopeId: 'user_osslocal', tasks: [], nextCursor: null } },
      health: { core: { state: 'healthy' }, audio: { state: 'healthy' } },
      coreUnavailable: false, coreRecovering: false, coreIncompatible: false,
      voice: {
        status: { sessionState, muted: false, error, unavailable: error !== null, liveSessionId: null },
        actions: { dismissError: onDismissError, start: async () => true, end: vi.fn(), retry: vi.fn(), retryCall: vi.fn(), setMuted: vi.fn() },
      },
    },
    shell: { navigate: onNavigate, navigateExplicitly: vi.fn(), closeSettings: vi.fn(), confirmQuit: vi.fn() },
    lifecycle: { openTaskConversation: vi.fn() },
    workspace: { sidebarOpen, showSidePanel: onExpandSidebar },
    composer: {
      lesson: { progress: null, stop: vi.fn() },
      voiceDestination: {
        destination: { kind: 'tasks' as const }, sessionAgent: null, projects: [], open: null, openChatAgent: null, agentPick: null,
        tasksAgent: { openTask: null, home: null }, chooseDestination: vi.fn(), pickAgent: vi.fn(), loadModels: async () => [], openRequest: onOpenRequest,
      },
    },
  } as unknown as ConsoleCompositionPorts;
  return (<><div id="sidebar-voice-dock" /><ConsoleOverlayRegion ports={ports} /></>);
}

describe('OSS unconfigured Voice (Left Option) and Dictation (Left Control) surfaces', () => {
  let host: HTMLDivElement;
  let companionHost: HTMLDivElement;
  let root: Root;
  let companionRoot: Root;

  beforeEach(() => {
    vi.clearAllMocks();
    native.reset();
    vi.spyOn(document, 'hasFocus').mockImplementation(() => native.focused);
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    host = document.createElement('div');
    companionHost = document.createElement('div');
    document.body.append(host, companionHost);
    root = createRoot(host);
    companionRoot = createRoot(companionHost);
  });

  afterEach(async () => {
    await act(async () => { companionRoot.unmount(); root.unmount(); });
    companionHost.remove();
    host.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('renders calm sleek VoiceCallPill in both sidebar dock and companion window, navigating to settings', async () => {
    expect(pillErrorSummary('Anything', 'voice_not_configured')).toEqual({
      headline: 'Voice not configured',
      detail: 'Add your Gemini key in Settings',
      actionLabel: 'Open Settings',
      opensPermissions: false,
      opensSettings: true,
      calm: true,
    });

    const navigate = vi.fn();
    const dismiss = vi.fn();
    const openRequest = vi.fn();
    const expandSidebar = vi.fn();
    const unconfiguredError: ErrorPayload = {
      kind: 'voice_not_configured',
      message: VOICE_NOT_CONFIGURED_MESSAGE,
      fix_deeplink: 'settings',
      transient: true,
    };

    await act(async () => {
      root.render(<OverlayHarness error={unconfiguredError} onOpenRequest={openRequest} onNavigate={navigate} onDismissError={dismiss} />);
      companionRoot.render(<CompanionApp />);
    });
    await act(async () => { await Promise.resolve(); });

    const dock = host.querySelector('#sidebar-voice-dock')!;
    const dockedGroup = dock.querySelector<HTMLElement>('[role="group"]');
    expect(dockedGroup?.className).toContain('border-border-strong');
    expect(dockedGroup?.className).not.toContain('border-danger/30');
    expect(dock.querySelector('[role="status"]')?.textContent).toBe('Voice not configured');
    expect(dock.querySelector('[data-testid="voice-pill-error-detail"]')?.textContent).toBe('Add your Gemini key in Settings');
    expect(document.body.querySelector('[data-exec-toast]')).toBeNull();

    const dockedSettingsBtn = [...dock.querySelectorAll('button')].find((b) => b.textContent === 'Open Settings');
    expect(dockedSettingsBtn?.className).toContain('bg-primary');
    await act(async () => { dockedSettingsBtn?.click(); });
    expect(openRequest).not.toHaveBeenCalled();
    expect(dismiss).toHaveBeenCalledOnce();
    expect(navigate).toHaveBeenCalledWith('settings:general:gemini');

    // Collapsed 52px rail renders VoiceUnconfiguredRailDock without force-expanding the sidebar.
    navigate.mockClear();
    dismiss.mockClear();
    await act(async () => {
      root.render(
        <OverlayHarness
          error={unconfiguredError} sidebarOpen={false} onExpandSidebar={expandSidebar}
          onOpenRequest={openRequest} onNavigate={navigate} onDismissError={dismiss}
        />,
      );
    });
    expect(expandSidebar).not.toHaveBeenCalled();
    const rail = dock.querySelector<HTMLElement>('[data-testid="voice-unconfigured-rail-dock"]');
    expect(rail).not.toBeNull();
    await act(async () => {
      rail?.querySelector<HTMLButtonElement>('button[aria-label="Open Settings"]')?.click();
      rail?.querySelector<HTMLButtonElement>('button[aria-label="Dismiss"]')?.click();
    });
    expect(openRequest).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith('settings:general:gemini');
    expect(dismiss).toHaveBeenCalledTimes(2);
    navigate.mockClear();
    dismiss.mockClear();
    native.openConsole.mockClear();
    native.focused = false;
    await act(async () => {
      window.dispatchEvent(new Event('blur'));
      native.onDockChanged?.({ docked: false });
    });

    expect(dock.childElementCount).toBe(0);
    expect(native.companionSync.mock.lastCall?.[0]).toEqual({
      sessionState: 'error',
      muted: false,
      destination: 'Choose a bot',
      callError: VOICE_NOT_CONFIGURED_MESSAGE,
      callErrorKind: 'voice_not_configured',
    });

    const floatingGroup = companionHost.querySelector<HTMLElement>('[role="group"]');
    expect(floatingGroup?.className).toContain('border-border-strong');
    expect(floatingGroup?.className).not.toContain('border-danger/30');
    expect(companionHost.querySelector('[role="status"]')?.textContent).toBe('Voice not configured');
    const floatingSettingsBtn = [...companionHost.querySelectorAll('button')].find((b) => b.textContent === 'Open Settings');
    expect(floatingSettingsBtn?.className).toContain('bg-primary');
    await act(async () => { floatingSettingsBtn?.click(); });
    expect(native.companionAct).toHaveBeenCalledWith('retry_voice');
    expect(dismiss).toHaveBeenCalledOnce();
    expect(native.openConsole).toHaveBeenCalledOnce();
    expect(navigate).toHaveBeenCalledWith('settings:general:gemini');
  });

  it('renders sleek DictationDock (expanded and 52px collapsed) and DictationNotConfiguredPill in CompanionApp', async () => {
    const onAction = vi.fn();
    await act(async () => { root.render(<DictationDock pill="not_configured" collapsed={false} onAction={onAction} />); });
    expect(host.querySelector('[data-testid="dictation-dock"]')).not.toBeNull();
    expect(host.querySelector('[role="status"]')?.textContent).toBe('Not configured');
    expect(host.textContent).toContain('Add an API key in Settings');
    expect(host.innerHTML).not.toContain('bg-danger/15');
    const setupBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Open Settings to configure dictation"]');
    expect(setupBtn?.textContent).toBe('Set up');
    expect(setupBtn?.className).toContain('bg-primary');
    await act(async () => {
      setupBtn?.click();
      host.querySelector<HTMLButtonElement>('button[aria-label="Dismiss"]')?.click();
    });
    expect(onAction.mock.calls).toEqual([['open_settings'], ['dismiss']]);

    onAction.mockClear();
    await act(async () => { root.render(<DictationDock pill="not_configured" collapsed onAction={onAction} />); });
    const collapsed = host.querySelector<HTMLElement>('[data-testid="dictation-dock-collapsed"]');
    const collapsedSetup = collapsed?.querySelector<HTMLButtonElement>('button[aria-label="Open Settings to configure dictation"]');
    expect(collapsedSetup?.textContent).toBe('');
    expect(collapsedSetup?.className).toContain('size-8');
    await act(async () => {
      collapsedSetup?.click();
      collapsed?.querySelector<HTMLButtonElement>('button[aria-label="Dismiss"]')?.click();
    });
    expect(onAction.mock.calls).toEqual([['open_settings'], ['dismiss']]);

    vi.useFakeTimers();
    native.dictationCurrent = { pill: 'not_configured' };
    await act(async () => { companionRoot.render(<CompanionApp />); });
    await act(async () => { await Promise.resolve(); });
    const pill = companionHost.querySelector<HTMLElement>('[data-testid="dictation-not-configured-pill"]');
    expect(pill?.className).toContain('border-border-strong');
    expect(pill?.textContent).toContain('Dictation not configured');
    expect(companionHost.querySelector('.pill-out')).toBeNull();
    const openBtn = [...(pill?.querySelectorAll('button') ?? [])].find((b) => b.textContent === 'Open Settings');
    await act(async () => {
      openBtn?.click();
      pill?.querySelector<HTMLButtonElement>('button[aria-label="Dismiss"]')?.click();
    });
    expect(native.dictationAct.mock.calls).toEqual([['open_settings'], ['dismiss']]);

    // Smooth 180ms pill-out fade before unmounting when dictation.pill clears.
    await act(async () => { native.emitDictation({ pill: null }); });
    expect(companionHost.querySelector('.pill-out [data-testid="dictation-not-configured-pill"]')).not.toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(PILL_EXIT_MS + 10); });
    expect(companionHost.querySelector('[data-testid="dictation-not-configured-pill"]')).toBeNull();
  });

  it('suppresses VoiceErrorGate toasts for voice_not_configured and dictation_not_configured', async () => {
    for (const kind of ['voice_not_configured', 'dictation_not_configured']) {
      await act(async () => {
        root.render(
          <VoiceErrorGate
            sessionState="error" voiceUnavailable
            error={{ kind, message: VOICE_NOT_CONFIGURED_MESSAGE, fix_deeplink: 'settings', transient: true }}
            onRetryVoice={vi.fn()} onOpenSettings={vi.fn()}
          />,
        );
      });
      expect(host.innerHTML).toBe('');
      expect(document.body.querySelector('[data-exec-toast]')).toBeNull();
    }
    await act(async () => {
      root.render(<VoiceCallPill state="idle" muted={false} destinationLabel="Tasks" callError="Missing" errorKind="voice_not_configured" onMuteChange={vi.fn()} onEnd={vi.fn()} />);
    });
    expect(host.querySelector('[role="status"]')?.textContent).toBe('Voice not configured');
  });
});
