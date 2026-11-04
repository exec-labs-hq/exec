import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { orchestrationUpdateSettings } from '../../api/settings.js';
import { useSwarmAvailability } from '../useSwarmAvailability.js';

const native = vi.hoisted(() => ({ enabled: true, fail: false }));
vi.mock('../../../../platform/tauri/client.js', () => ({
  invokeFinite: async (command: string, input?: { settings: { delegationEnabled: boolean } }) => {
    if (native.fail) throw new Error('Unavailable');
    if (command === 'orchestration_update_settings') native.enabled = input!.settings.delegationEnabled;
    return { delegationEnabled: native.enabled, openTabsInBackground: false, rsiSwarmEnabled: false };
  },
}));

let root: Root;
let latest: ReturnType<typeof useSwarmAvailability>;
function Probe() { latest = useSwarmAvailability(true, null); return null; }
beforeEach(async () => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  native.enabled = true; native.fail = false;
  root = createRoot(document.createElement('div'));
  await act(async () => root.render(<Probe />));
});
afterEach(async () => { await act(async () => root.unmount()); });

test('a confirmed Settings change updates an already mounted composer without polling or focus', async () => {
  expect(latest.disabledReason).toBeNull();
  await act(async () => { await orchestrationUpdateSettings({ delegationEnabled: false, openTabsInBackground: false, rsiSwarmEnabled: false }); });
  expect(latest.disabledReason).toBe('Delegation is off in Settings.');
  await act(async () => { await orchestrationUpdateSettings({ delegationEnabled: true, openTabsInBackground: false, rsiSwarmEnabled: false }); });
  expect(latest.disabledReason).toBeNull();
});

test('a failed Settings save cannot advertise the unconfirmed choice', async () => {
  native.fail = true;
  await act(async () => { await expect(orchestrationUpdateSettings({ delegationEnabled: false, openTabsInBackground: false, rsiSwarmEnabled: false })).rejects.toThrow(); });
  expect(latest.disabledReason).toBeNull();
});

test('an unavailable settings read keeps Swarm disabled with a retry reason until a confirmed read', async () => {
  native.fail = true;
  await act(async () => latest.refreshAvailability());
  expect(latest.disabledReason).toBe('Delegation settings are unavailable. Try again.');
  native.fail = false;
  await act(async () => latest.refreshAvailability());
  expect(latest.disabledReason).toBeNull();
});
