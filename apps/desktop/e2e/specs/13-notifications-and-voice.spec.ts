import { expect, test } from '../fixtures/test.js';
import { openRecoveryChat } from './recovery-helpers.js';

test.describe('Notifications Inbox, Bell Routing, Live Push Events & Voice Settings', () => {
  test('renders Home NotificationInbox, opens full Notifications page via bell, filters by source, and marks read', async ({
    page,
    tauriHost,
  }) => {
    await page.goto('/console.html');

    await expect(page.getByRole('heading', { name: 'Notifications' })).toBeVisible();
    await expect(page.getByText('Something needs a look').first()).toBeVisible();

    const bellBtn = page.getByRole('button', { name: /^Notifications/i });
    await expect(bellBtn).toBeVisible();
    await bellBtn.click();

    await expect.poll(() => tauriHost.getInvocations('exec_mark_notifications_read').length).toBeGreaterThan(0);
    await expect(page.getByRole('button', { name: 'Mark all as read' })).toBeVisible();

    const needsActionPill = page.getByRole('tab', { name: /Needs action/i });
    await needsActionPill.click();
    await expect.poll(() => tauriHost.getInvocations('exec_list_notifications').length).toBeGreaterThanOrEqual(2);
  });

  test('updates notification badge live on exec://notifications-changed event and opens Voice & Audio settings tab', async ({
    page,
    tauriHost,
  }) => {
    await page.goto('/console.html');

    const baseRecord = structuredClone(tauriHost.state.notifications.records[0]!);
    tauriHost.state.notifications.records.push(
      { ...baseRecord, id: 'notif-2', readAtMs: null, resolvedAtMs: null },
      { ...baseRecord, id: 'notif-3', readAtMs: null, resolvedAtMs: null },
    );
    await tauriHost.emit('exec://notifications-changed', {});
    await expect(page.getByRole('button', { name: 'Notifications, 3 unread' })).toBeVisible();

    await page.getByRole('button', { name: 'Settings' }).click();
    const settingsRegion = page.getByRole('region', { name: 'Settings' });
    await expect(settingsRegion).toBeVisible();

    await settingsRegion.getByRole('tab', { name: 'Voice & Audio' }).click();
    await expect(settingsRegion.getByRole('heading', { name: 'Voice & Audio' })).toBeVisible();
  });

  test('drains native notification activation and opens the authoritative Run target', async ({ page, tauriHost }) => {
    await page.goto('/console.html');
    await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible();
    await expect.poll(() => tauriHost.getInvocations('take_notification_activation').length).toBeGreaterThan(0);
    tauriHost.state.notifications.pendingActivationId = 'notif-1';
    await tauriHost.emit('exec://notification-activation', { id: 'notif-1' });
    await expect(page.getByRole('heading', { name: 'Run 1', exact: true })).toBeVisible();
    expect(tauriHost.getInvocations('exec_resolve_notification_target').at(-1)?.args).toEqual({ notification_id: 'notif-1' });
    expect(tauriHost.state.notifications.pendingActivationId).toBeNull();
    await expect(page.getByRole('textbox', { name: 'Your answer (required)', exact: true })).toBeVisible();
    await expect(page.getByText('Should we keep backward-compatible columns during rollout?', { exact: true })).toBeVisible();
  });

  test('starts Voice, toggles microphone privacy, delivers a transcript once and stops capture', async ({ page, tauriHost }) => {
    await openRecoveryChat(page);
    const composer = page.getByRole('textbox', { name: 'Task for coding agent' });
    await composer.focus();
    await page.getByRole('button', { name: 'Switch to voice' }).click();
    await page.getByRole('button', { name: 'Voice is off', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Listening', exact: true })).toBeVisible();
    expect(tauriHost.getInvocations('wake').at(-1)?.args).toEqual({ mode: 'hands_free' });
    await page.getByRole('button', { name: 'Mute microphone', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Unmute microphone' })).toHaveAttribute('aria-pressed', 'true');
    expect(tauriHost.getInvocations('set_voice_muted').at(-1)?.args).toEqual({ muted: true });
    await page.getByRole('button', { name: 'Unmute microphone' }).click();
    await expect(page.getByRole('button', { name: 'Mute microphone', exact: true })).toHaveAttribute('aria-pressed', 'false');
    const transcript = { messageId: 'voice-proof-1', text: 'Check the microphone privacy boundary.', createdAt: Date.now() };
    await tauriHost.emit('voice:transcript', transcript);
    await expect(page.getByText(`Processed: ${transcript.text}`, { exact: true })).toBeVisible();
    await tauriHost.emit('voice:transcript', transcript);
    expect(tauriHost.getInvocations('harness_session_send')).toHaveLength(1);
    expect(tauriHost.getInvocations('harness_session_send')[0]?.args).toMatchObject({
      conversation_id: 'conv-main', text: transcript.text, display_text: transcript.text,
    });
    await page.getByRole('button', { name: 'Listening', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Voice is off', exact: true })).toBeVisible();
    expect(tauriHost.getInvocations('cancel')).toHaveLength(1);
  });

  test('shows Voice failure, retries the real command and clears recovery on idle', async ({ page, tauriHost }) => {
    await openRecoveryChat(page);
    await page.getByRole('textbox', { name: 'Task for coding agent' }).focus();
    await page.getByRole('button', { name: 'Switch to voice' }).click();
    await tauriHost.emit('error', {
      kind: 'voice_unavailable', message: "Voice isn't available right now. You can keep using text.", transient: false,
    });
    await tauriHost.emit('state:changed', { state: 'error', mode: null, session_id: null });
    await expect(page.getByText('Voice needs attention', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Try again', exact: true }).click();
    await expect.poll(() => tauriHost.getInvocations('retry_voice').length).toBe(1);
    await tauriHost.emit('state:changed', { state: 'idle', mode: null, session_id: null });
    await expect(page.getByText('Voice needs attention', { exact: true })).toBeHidden();
    await expect(page.getByRole('button', { name: 'Voice is off', exact: true })).toBeVisible();
  });
});
