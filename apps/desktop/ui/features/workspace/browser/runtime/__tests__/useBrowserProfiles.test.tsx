import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { TWO_PROFILES, WORK } from '../../__tests__/profileFixtures.js';
import { onToastDispatchedForTest } from '../../../../../components/toast.js';
import { useBrowserProfiles, type BrowserProfilesController } from '../useBrowserProfiles.js';

const mocks = vi.hoisted(() => ({
  browserProfiles: vi.fn(),
  browserProfileSwitch: vi.fn(),
}));

vi.mock('../../../../../platform/tauri/browser-profiles.js', () => ({
  browserProfiles: mocks.browserProfiles,
  browserProfileSwitch: mocks.browserProfileSwitch,
  browserProfileCreate: vi.fn(),
  browserProfileSync: vi.fn(),
  browserProfileDelete: vi.fn(),
  onBrowserProfilesChanged: () => Promise.resolve(() => {}),
}));

let controller: BrowserProfilesController;
function Probe(): null {
  controller = useBrowserProfiles();
  return null;
}

let host: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  mocks.browserProfiles.mockResolvedValue(TWO_PROFILES);
  host = document.createElement('div');
  root = createRoot(host);
  await act(async () => root.render(<Probe />));
});

afterEach(async () => {
  await act(async () => root.unmount());
});

test('reads the profiles and knows the one in use', () => {
  expect(controller.active?.name).toBe('Ada Lovelace');
  expect(controller.profiles?.profiles).toHaveLength(2);
});

test('one action runs at a time, even for two clicks in one frame', async () => {
  let finish: () => void = () => {};
  mocks.browserProfileSwitch.mockReturnValue(new Promise<void>((resolve) => { finish = resolve; }));

  let first: Promise<boolean> = Promise.resolve(false);
  let second: Promise<boolean> = Promise.resolve(false);
  await act(async () => {
    first = controller.switchTo(WORK.id);
    second = controller.switchTo(WORK.id);
  });

  expect(mocks.browserProfileSwitch).toHaveBeenCalledTimes(1);
  expect(await second).toBe(false);
  expect(controller.pending).toEqual({ action: 'switch', id: WORK.id });
  await act(async () => finish());
  expect(await first).toBe(true);
  expect(controller.pending).toBeNull();
});

test('a failed action hides raw exception details without duplicate imperative toast and resolves false', async () => {
  const toasts: string[] = [];
  const off = onToastDispatchedForTest((event) => toasts.push(event.body));
  mocks.browserProfileSwitch.mockRejectedValue(new Error('raw internal sqlite details'));

  let result = true;
  await act(async () => { result = await controller.switchTo(WORK.id); });
  off();

  expect(result).toBe(false);
  expect(controller.error).toBe('Could not switch profiles. Try again.');
  expect(toasts).toEqual([]);
});
