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

test('a personal activation resolves the Task conversation id that the UI opens', async () => {
  const host = new PlaywrightTauriHost();
  hosts.push(host);
  const target = await host.invoke('console', 'exec_resolve_notification_target', {
    notification_id: 'notif-personal',
  }) as { kind: string; chatId: string; conversationId: string };
  expect(target).toEqual({ kind: 'personal_chat', chatId: 'chat-thread', conversationId: 'chat-conversation' });
  const opened = await host.invoke('console', 'harness_conversation_open', {
    conversation_id: target.conversationId,
  }) as { binding: { id: string } };
  expect(opened.binding.id).toBe(target.conversationId);
});
