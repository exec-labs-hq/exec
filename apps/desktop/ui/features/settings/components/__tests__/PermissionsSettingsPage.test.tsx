import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { PermissionSnapshot } from '../../../../platform/tauri/event-contract.js';
import { PermissionsSettingsPage } from '../PermissionsSettingsPage.js';

const mocks = vi.hoisted(() => ({ status: vi.fn(), setup: vi.fn() }));
vi.mock('../../../../platform/tauri/permissions.js', () => ({
  permissionStatus: mocks.status,
  requestPermissionSetup: mocks.setup,
}));
vi.mock('../../../../components/hooks/use-core-event.js', () => ({ useCoreEvent: () => undefined }));

const snapshot = (over: Partial<PermissionSnapshot> = {}): PermissionSnapshot => ({
  platform: 'macos',
  accessibility: 'granted',
  screenRecording: 'not_granted',
  microphone: 'unknown',
  inputMonitoring: 'not_granted',
  ...over,
});

let host: HTMLDivElement;
let root: Root;
const settle = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });
const button = (label: string) => host.querySelector(`[aria-label="${label}"]`) as HTMLElement | null;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
});

async function open() {
  await act(async () => root.render(<PermissionsSettingsPage />));
  await settle();
}

test('lists all four grants with the action each state calls for', async () => {
  mocks.status.mockResolvedValue(snapshot());
  await open();
  for (const title of ['Microphone', 'Accessibility', 'Input Monitoring', 'Screen Recording']) {
    expect(host.textContent).toContain(title);
  }
  expect(button('Open Accessibility permission')).not.toBeNull();
  expect(button('Fix Input Monitoring permission')).not.toBeNull();
  expect(button('Fix Screen Recording permission')).not.toBeNull();
  expect(button('Try again Microphone permission')).not.toBeNull();
  expect(host.textContent).toContain('a screenshot and screen text go to your coding agent');
  expect(host.textContent).toContain('may retain this content in conversation history');
  expect(host.textContent).toContain('known sensitive apps and fields');
});

test('Screen Recording grant explains drawing on screen and names ~/exec/overlay-drawings', async () => {
  mocks.status.mockResolvedValue(snapshot());
  await open();
  expect(host.textContent).toContain(
    'Drawing on your screen while you hold the voice key is different: it sends that whole screen as it is to the voice and saves a copy in ~/exec/overlay-drawings.',
  );
});

test('Fix starts setup for that one grant, and Try again never opens a consent sheet', async () => {
  mocks.status.mockResolvedValue(snapshot());
  mocks.setup.mockResolvedValue(snapshot({ inputMonitoring: 'granted' }));
  await open();
  await act(async () => button('Try again Microphone permission')?.click());
  expect(mocks.setup).not.toHaveBeenCalled();
  await act(async () => button('Fix Input Monitoring permission')?.click());
  await settle();
  expect(mocks.setup).toHaveBeenCalledTimes(1);
  expect(mocks.setup).toHaveBeenCalledWith('input_monitoring');
  expect(button('Open Input Monitoring permission')).not.toBeNull();
});

test('an unsupported platform shows no grants to fix', async () => {
  mocks.status.mockResolvedValue(snapshot({ platform: 'unsupported' }));
  await open();
  expect(host.textContent).not.toContain('Input Monitoring');
});

test('a failed native read shows every grant as unverified instead of waiting forever', async () => {
  mocks.status.mockRejectedValue(new Error('no'));
  await open();
  expect(host.textContent).toContain("Couldn't verify");
  expect(host.textContent).not.toContain('Checking');
});
