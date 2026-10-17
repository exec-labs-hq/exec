import { afterEach, expect, test } from 'vitest';
import { PlaywrightTauriHost } from '../host/tauri-host.js';

const hosts: PlaywrightTauriHost[] = [];
afterEach(async () => { await Promise.all(hosts.splice(0).map((host) => host.dispose())); });

const take = (host: PlaywrightTauriHost) => host.invoke('console', 'take_notification_activation', {});

test('take_notification_activation returns a bare string id once, then null (native Option<String>)', async () => {
  const host = new PlaywrightTauriHost();
  hosts.push(host);
  expect(await take(host)).toBeNull();
  host.state.notifications.pendingActivationId = 'notif-1';
  expect(await take(host)).toBe('notif-1');
  expect(await take(host)).toBeNull();
});
