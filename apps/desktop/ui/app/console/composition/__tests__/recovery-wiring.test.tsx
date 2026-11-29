import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import { ConsoleMainRegion } from '../ConsoleMainRegion.js';
import { ConsoleOverlayRegion } from '../ConsoleOverlayRegion.js';
import { CoreRecoveryOverlay } from '../../shell/CoreRecoveryOverlay.js';

vi.mock('../../../../features/notifications/public.js', () => ({ useNotificationOpener: () => vi.fn() }));
vi.mock('../../../../features/settings/public.js', () => ({ SettingsOverlay: () => null,
  settingsTabForRoute: () => 'general', routeForSettingsTab: () => 'settings' }));
vi.mock('../../../../features/voice/public.js', () => ({ VoiceErrorGate: () => null, DictationSidebarDock: () => null, VoiceCallPillContainer: () => null }));
vi.mock('../ConsoleComposerRegion.js', () => ({ ConsoleComposerRegion: () => null }));
vi.mock('../ConsoleFeatureRoutes.js', () => ({ ConsoleFeatureRoutes: () => null }));
vi.mock('../ConsoleHomeRegion.js', () => ({ ConsoleHomeRegion: () => null }));
vi.mock('../ConsoleWorkspaceCanvasRegion.js', () => ({ ConsoleWorkspaceCanvasRegion: () => null }));
vi.mock('../ConsoleWorkspaceChromeRegion.js', () => ({ ConsoleWorkspaceChromeRegion: () => null }));

test('voice health recovery retries voice while preserving the conversation runtime', async () => {
  const voiceRetry = vi.fn().mockResolvedValue(undefined);
  const coreRestart = vi.fn().mockResolvedValue(undefined);
  const scene = ConsoleMainRegion({ ports: { root: { storageHealth: 'healthy', health: {},
    voice: { actions: { retry: voiceRetry } }, restartedCore: coreRestart } } as never });
  await scene.props.children[0].props.onRetryAudio();
  expect(voiceRetry).toHaveBeenCalledOnce();
  expect(coreRestart).not.toHaveBeenCalled();
});

test('critical recovery stays global and voice recovery preserves its asynchronous action', async () => {
  const coreRestart = vi.fn();
  const voiceRetry = vi.fn().mockResolvedValue(undefined);
  const endCall = vi.fn();
  const mute = vi.fn();
  const lessonStop = vi.fn();
  let scene!: ReturnType<typeof ConsoleOverlayRegion>;
  function Capture() { scene = ConsoleOverlayRegion({ ports: { root: {
    route: 'settings', routeState: { isSettingsRoute: true }, currentUser: null,
    taskRuntimeState: { taskState: { scopeId: null, tasks: [], nextCursor: null } },
    health: { core: { state: 'unavailable', message: 'Exec could not reconnect.' } },
    voice: { status: { sessionState: 'listening', muted: true }, actions: { retry: voiceRetry, end: endCall, setMuted: mute } },
    coreUnavailable: true,
    coreRecovering: false, coreIncompatible: false, restartedCore: coreRestart,
  }, shell: { navigate: vi.fn(), closeSettings: vi.fn(), confirmQuit: vi.fn() },
    lifecycle: { openTaskConversation: vi.fn() },
    composer: { lesson: { progress: { step: 2, total: 5 }, stop: lessonStop }, voiceDestination: { destination: { kind: 'tasks' }, open: null, openChatAgent: null, agentPick: null, tasksAgent: { openTask: null, home: { harnessId: 'pi', modelId: null } },
      chooseDestination: vi.fn(), chooseAgent: vi.fn() } } } as never }); return null; }
  renderToStaticMarkup(<Capture />);
  const recovery = scene.props.children[1];
  expect(recovery.type).toBe(CoreRecoveryOverlay);
  expect(recovery.props.onRetry).toBeUndefined();
  expect(recovery.props.onRestart).toBeTypeOf('function');
  expect(recovery.props.onQuit).toBeTypeOf('function');
  expect(scene.props.children[2].props.onRetryVoice).toBe(voiceRetry);
  await scene.props.children[2].props.onRetryVoice();
  expect(voiceRetry).toHaveBeenCalledOnce();
  expect(coreRestart).not.toHaveBeenCalled();
  // The call pill is mounted with the live voice state, the destination and the mute and end actions.
  expect(scene.props.children[3].props).toMatchObject({
    sessionState: 'listening', muted: true, destination: { kind: 'tasks' }, open: null, agentPick: null, tasksAgent: { openTask: null, home: { harnessId: 'pi', modelId: null } },
  });
  expect(scene.props.children[3].props.onEnd).toBe(endCall);
  expect(scene.props.children[3].props.onMuteChange).toBe(mute);
  // The lesson being taught shows on the pill, and the person can stop it from there.
  expect(scene.props.children[3].props.lesson).toEqual({ step: 2, total: 5 });
  expect(scene.props.children[3].props.onStopLesson).toBe(lessonStop);
});

test('critical recovery covers the window above Settings and floating project errors', async () => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => {
      root.render(
        <CoreRecoveryOverlay
          state="unavailable"
          message="Exec could not reconnect."
          onRestart={vi.fn()}
          onQuit={vi.fn()}
        />,
      );
    });
    expect(host.firstElementChild?.className).toContain('fixed');
    expect(host.firstElementChild?.className).toContain('z-[100]');
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(document.body.querySelectorAll('[role="alert"]')).toHaveLength(1);
    expect(document.body.textContent).not.toContain('Dismiss notification');
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
