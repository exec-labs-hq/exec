import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import { ConsoleMainRegion } from '../ConsoleMainRegion.js';
import { ConsoleOverlayRegion } from '../ConsoleOverlayRegion.js';
import { CoreRecoveryOverlay } from '../../shell/CoreRecoveryOverlay.js';

vi.mock('../../../../features/notifications/public.js', () => ({ useNotificationOpener: () => vi.fn() }));
vi.mock('../../../../features/settings/public.js', () => ({ SettingsOverlay: () => null,
  settingsTabForRoute: () => 'general', routeForSettingsTab: () => 'settings' }));
vi.mock('../../../../features/voice/public.js', () => ({ VoiceErrorGate: () => null }));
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
  let scene!: ReturnType<typeof ConsoleOverlayRegion>;
  function Capture() { scene = ConsoleOverlayRegion({ ports: { root: {
    route: 'settings', routeState: { isSettingsRoute: true }, currentUser: null,
    health: { core: { state: 'unavailable', message: 'Exec could not reconnect.' } },
    voice: { status: {}, actions: { retry: voiceRetry } }, coreUnavailable: true,
    coreRecovering: false, coreIncompatible: false, restartedCore: coreRestart,
  }, shell: { navigate: vi.fn(), closeSettings: vi.fn(), confirmQuit: vi.fn() },
    lifecycle: { openTaskConversation: vi.fn() } } as never }); return null; }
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
});

test('critical recovery covers the window above Settings and floating project errors', () => {
  const scene = CoreRecoveryOverlay({ state: 'unavailable', message: 'Exec could not reconnect.',
    onRestart: vi.fn(), onQuit: vi.fn() });
  expect(scene.props.className).toContain('fixed');
  expect(scene.props.className).toContain('z-[100]');
  const markup = renderToStaticMarkup(scene);
  expect(markup.match(/role="alert"/g)).toHaveLength(1);
  expect(markup).not.toContain('Dismiss notification');
});
