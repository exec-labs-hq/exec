import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type * as LoggingModule from '../../../platform/logging/index.js';
import type { LogFields } from '../../../platform/logging/index.js';
import { setLogTransportForTests, type ForwardedEvent } from '../../../platform/logging/transport.js';
import type { PermissionSnapshot } from '../../../platform/tauri/event-contract.js';
import type { PermissionKind } from '../../../platform/tauri/permissions.js';

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);

const mocks = vi.hoisted(() => ({
  permissionStatus: vi.fn<() => Promise<PermissionSnapshot>>(),
  requestPermissionSetup: vi.fn<(permission: PermissionKind) => Promise<PermissionSnapshot>>(),
  revealAccessibilityApp: vi.fn<() => Promise<void>>(),
  subscribe: vi.fn<(event: string, callback: (snapshot: PermissionSnapshot) => void) => void>(),
  logError: vi.fn<(message: string, fields?: LogFields) => void>(),
}));

vi.mock('../../../platform/tauri/permissions.js', () => ({
  permissionStatus: mocks.permissionStatus,
  requestPermissionSetup: mocks.requestPermissionSetup,
  revealAccessibilityApp: mocks.revealAccessibilityApp,
}));

vi.mock('../../../components/hooks/use-core-event.js', () => ({
  useCoreEvent: mocks.subscribe,
}));

vi.mock('../../../platform/logging/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof LoggingModule>();
  return {
    ...actual,
    createLogger: (component: string) => {
      const logger = actual.createLogger(component);
      if (component !== 'onboarding') return logger;
      return {
        ...logger,
        error: (message: string, fields?: LogFields): void => {
          mocks.logError(message, fields);
          logger.error(message, fields);
        },
      };
    },
  };
});

import { OnboardingErrorBoundary } from '../components/OnboardingErrorBoundary.js';
import { PermissionsBody } from '../components/PermissionsBody.js';
import { OnboardingScreen } from '../screens/OnboardingScreen.js';
let host: HTMLDivElement;
let root: Root;

function makeSnapshot(overrides: Partial<PermissionSnapshot> = {}): PermissionSnapshot {
  return {
    platform: 'macos',
    microphone: 'granted',
    accessibility: 'not_granted',
    inputMonitoring: 'unknown',
    screenRecording: 'not_granted',
    ...overrides,
  };
}

async function renderPermissions(onReadyChange?: (ready: boolean) => void): Promise<void> {
  await act(async () => {
    root.render(<PermissionsBody onReadyChange={onReadyChange} />);
  });
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function CrashingChild({ error }: { error: Error }): React.JSX.Element {
  throw error;
}

beforeEach(() => {
  mocks.permissionStatus.mockReset();
  mocks.requestPermissionSetup.mockReset();
  mocks.revealAccessibilityApp.mockReset();
  mocks.subscribe.mockClear();
  mocks.logError.mockReset();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  host.remove();
  vi.restoreAllMocks();
});

test('PermissionsBody renders microphone, accessibility, and input_monitoring grants and omits screen_recording on macOS', async () => {
  mocks.permissionStatus.mockResolvedValue(makeSnapshot({ platform: 'macos' }));
  await renderPermissions();

  const heading = host.querySelector('[id="onboarding-permissions-heading"]');
  expect(heading?.textContent).toBe('System access');

  expect(host.textContent).toContain('Microphone');
  expect(host.textContent).toContain('So Exec can hear you.');
  expect(host.querySelector('[aria-label="Open Microphone permission"]')).not.toBeNull();

  expect(host.textContent).toContain('Accessibility');
  expect(host.textContent).toContain('So dictation can type into other apps.');
  expect(host.querySelector('[aria-label="Fix Accessibility permission"]')).not.toBeNull();

  expect(host.textContent).toContain('Input Monitoring');
  expect(host.textContent).toContain('So your talk keys work in any app.');
  expect(host.querySelector('[aria-label="Try again Input Monitoring permission"]')).not.toBeNull();

  expect(host.textContent).not.toContain('Screen Recording');
  expect(host.querySelector('[aria-label*="Screen Recording"]')).toBeNull();
  expect(host.textContent).not.toContain('Nothing to allow');
});

test('PermissionsBody renders SettingsEmpty "Nothing to allow" when permissions.platform is unsupported', async () => {
  mocks.permissionStatus.mockResolvedValue(makeSnapshot({ platform: 'unsupported' }));
  const onReadyChange = vi.fn();
  await renderPermissions(onReadyChange);

  expect(onReadyChange).toHaveBeenLastCalledWith(true);
  expect(host.textContent).toContain('Nothing to allow');
  expect(host.textContent).toContain('This computer does not ask for these permissions.');
  expect(host.querySelector('[aria-label*="Microphone permission"]')).toBeNull();
  expect(host.querySelector('[aria-label*="Accessibility permission"]')).toBeNull();
  expect(host.querySelector('[aria-label*="Input Monitoring permission"]')).toBeNull();
  expect(host.querySelector('[aria-label*="Screen Recording permission"]')).toBeNull();
});

test('an unverified permission snapshot keeps onboarding blocked', async () => {
  mocks.permissionStatus.mockResolvedValue(makeSnapshot({ platform: 'unknown' }));
  const onReadyChange = vi.fn();
  await renderPermissions(onReadyChange);
  expect(onReadyChange).toHaveBeenLastCalledWith(false);
  expect(onReadyChange).not.toHaveBeenCalledWith(true);
});

test('Accessibility setup offers the running copy while macOS still denies access', async () => {
  const denied = makeSnapshot();
  mocks.permissionStatus.mockResolvedValue(denied);
  mocks.requestPermissionSetup.mockResolvedValue(denied);
  mocks.revealAccessibilityApp.mockResolvedValue(undefined);
  await renderPermissions();

  const finderButton = () => host.querySelector<HTMLButtonElement>('button[aria-label="Show Exec in Finder"]');
  expect(finderButton()).toBeNull();
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Fix Accessibility permission"]')?.click());
  expect(mocks.requestPermissionSetup).toHaveBeenCalledWith('accessibility');
  expect(host.textContent).toContain('remove the existing Exec entry');
  expect(finderButton()).not.toBeNull();
  expect(mocks.revealAccessibilityApp).not.toHaveBeenCalled();

  await act(async () => finderButton()?.click());
  expect(mocks.revealAccessibilityApp).toHaveBeenCalledOnce();
  expect(host.querySelector('[aria-label="Fix Accessibility permission"]')).not.toBeNull();

  const notify = mocks.subscribe.mock.lastCall?.[1];
  await act(async () => notify?.(makeSnapshot({ accessibility: 'granted' })));
  expect(finderButton()).toBeNull();
  expect(host.querySelector('[aria-label="Open Accessibility permission"]')).not.toBeNull();
});

test('Input Monitoring setup also offers Finder bundle recovery and reopen guidance while denied', async () => {
  const denied = makeSnapshot({ accessibility: 'granted', inputMonitoring: 'not_granted' });
  mocks.permissionStatus.mockResolvedValue(denied);
  mocks.requestPermissionSetup.mockResolvedValue(denied);
  mocks.revealAccessibilityApp.mockResolvedValue(undefined);
  await renderPermissions();

  const finderButton = () => host.querySelector<HTMLButtonElement>('button[aria-label="Show Exec in Finder"]');
  expect(finderButton()).toBeNull();
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Fix Input Monitoring permission"]')?.click());
  expect(mocks.requestPermissionSetup).toHaveBeenCalledWith('input_monitoring');
  expect(host.textContent).toContain('remove the existing Exec entry');
  expect(host.textContent).toContain('reopen Exec if macOS asks');
  expect(finderButton()).not.toBeNull();
  await act(async () => finderButton()?.click());
  expect(mocks.revealAccessibilityApp).toHaveBeenCalledOnce();
});

test('Continue requires all three macOS grants, including when the form is submitted directly', async () => {
  vi.stubGlobal('matchMedia', () => ({
    matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(),
  }));
  const granted = makeSnapshot({ accessibility: 'granted', inputMonitoring: 'granted', microphone: 'granted' });
  mocks.permissionStatus.mockResolvedValue({ ...granted, accessibility: 'not_granted' });
  const account = { id: 'acct-maya', displayName: 'Maya Chen', firstName: 'Maya', email: 'maya@exec.test', imageUrl: null };
  await act(async () => {
    root.render(<OnboardingScreen account={account} onClose={vi.fn()} onBotCreated={vi.fn()} />);
  });
  const form = () => host.querySelector<HTMLFormElement>('section form')!;
  const submit = () => form().querySelector<HTMLButtonElement>('button[type="submit"]')!;
  await act(async () => form().requestSubmit());
  expect(host.querySelector('section h1')?.textContent).toBe('Allow access');
  const notify = () => mocks.subscribe.mock.calls.find(([event]) => event === 'perms:changed')?.[1];
  for (const key of ['microphone', 'accessibility', 'inputMonitoring'] as const) {
    await act(async () => notify()?.({ ...granted, [key]: 'not_granted' }));
    expect(submit().disabled).toBe(true);
    await act(async () => form().requestSubmit());
    expect(host.querySelector('section h1')?.textContent).toBe('Allow access');
  }
  await act(async () => notify()?.(granted));
  expect(submit().disabled).toBe(false);
  await act(async () => form().requestSubmit());
  expect(host.querySelector('section h1')?.textContent).toBe('Set up a coding agent');
  vi.unstubAllGlobals();
});

test('OnboardingErrorBoundary catches child render error, logs onboarding crashed, calls onError once, and renders null', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const forwarded: ForwardedEvent[] = [];
  const restoreTransport = setLogTransportForTests((event) => forwarded.push(event));
  const onError = vi.fn<() => void>();
  const crash = new Error('step failed to render');

  try {
    await act(async () => {
      root.render(
        <OnboardingErrorBoundary onError={onError}>
          <CrashingChild error={crash} />
        </OnboardingErrorBoundary>,
      );
    });

    expect(host.innerHTML).toBe('');
    expect(onError).toHaveBeenCalledTimes(1);
    expect(mocks.logError).toHaveBeenCalledTimes(1);
    expect(mocks.logError).toHaveBeenCalledWith('onboarding crashed', { error: crash });
    expect(forwarded).toHaveLength(1);
    expect(forwarded[0]).toMatchObject({
      level: 'error',
      component: 'onboarding',
      message: 'onboarding crashed',
    });
  } finally {
    restoreTransport();
  }
});
