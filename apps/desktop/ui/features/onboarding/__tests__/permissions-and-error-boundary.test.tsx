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
  logError: vi.fn<(message: string, fields?: LogFields) => void>(),
}));

vi.mock('../../../platform/tauri/permissions.js', () => ({
  permissionStatus: mocks.permissionStatus,
  requestPermissionSetup: mocks.requestPermissionSetup,
}));

vi.mock('../../../components/hooks/use-core-event.js', () => ({
  useCoreEvent: () => undefined,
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

async function renderPermissions(): Promise<void> {
  await act(async () => {
    root.render(<PermissionsBody />);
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
  expect(host.querySelector('[aria-label="Retry Input Monitoring permission"]')).not.toBeNull();

  expect(host.textContent).not.toContain('Screen Recording');
  expect(host.querySelector('[aria-label*="Screen Recording"]')).toBeNull();
  expect(host.textContent).not.toContain('Nothing to allow');
});

test('PermissionsBody renders SettingsEmpty "Nothing to allow" when permissions.platform is unsupported', async () => {
  mocks.permissionStatus.mockResolvedValue(makeSnapshot({ platform: 'unsupported' }));
  await renderPermissions();

  expect(host.textContent).toContain('Nothing to allow');
  expect(host.textContent).toContain('This computer does not ask for these permissions.');
  expect(host.querySelector('[aria-label*="Microphone permission"]')).toBeNull();
  expect(host.querySelector('[aria-label*="Accessibility permission"]')).toBeNull();
  expect(host.querySelector('[aria-label*="Input Monitoring permission"]')).toBeNull();
  expect(host.querySelector('[aria-label*="Screen Recording permission"]')).toBeNull();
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
