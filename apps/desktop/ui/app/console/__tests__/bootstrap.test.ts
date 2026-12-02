import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  installClerkDesktopBridge: vi.fn(),
  installClerkFapiTransport: vi.fn(),
  render: vi.fn(),
}));

vi.mock('react-dom/client', () => ({
  createRoot: () => ({ render: mocks.render }),
}));
vi.mock('../../../platform/clerk/clerk-desktop-bridge.js', () => ({
  installClerkDesktopBridge: mocks.installClerkDesktopBridge,
}));
vi.mock('../../../platform/clerk/clerk-fapi-transport.js', () => ({
  installClerkFapiTransport: mocks.installClerkFapiTransport,
}));

import { setOssModeForTests } from '../../../platform/oss/oss-mode.js';
import { mountConsole } from '../bootstrap.js';

let rootEl: HTMLDivElement;

beforeEach(() => {
  vi.clearAllMocks();
  rootEl = document.createElement('div');
  rootEl.id = 'root';
  document.body.append(rootEl);
  vi.stubEnv('VITE_CLERK_PUBLISHABLE_KEY', 'pk_test_Y2xlcmsuZXhlYy50ZXN0JA');
});

afterEach(() => {
  rootEl.remove();
  setOssModeForTests(null);
  vi.unstubAllEnvs();
});

test('does not install Clerk bridges in OSS mode even when VITE_CLERK_PUBLISHABLE_KEY is set', () => {
  setOssModeForTests(true);
  mountConsole('oss-app');

  expect(mocks.installClerkDesktopBridge).not.toHaveBeenCalled();
  expect(mocks.installClerkFapiTransport).not.toHaveBeenCalled();
  expect(mocks.render).toHaveBeenCalledWith('oss-app');
});

test('installs Clerk desktop bridge and FAPI transport outside OSS mode', () => {
  setOssModeForTests(false);
  mountConsole('cloud-app');

  expect(mocks.installClerkDesktopBridge).toHaveBeenCalledOnce();
  expect(mocks.installClerkFapiTransport).toHaveBeenCalledWith('pk_test_Y2xlcmsuZXhlYy50ZXN0JA');
  expect(mocks.render).toHaveBeenCalledWith('cloud-app');
});
