import { expect, test } from '../fixtures/test.js';
import { openRecoveryChat } from './recovery-helpers.js';
import { toasts } from '../fixtures/toasts.js';
import { openSettings } from './support/account-menu.js';

test.describe('Notifications Inbox, Inbox Routing, Live Push Events & Voice Settings', () => {
  test('Home shows bots and Search opens Notifications for filtering and marking read', async ({
    page,
    tauriHost,
  }) => {
    await page.goto('/console.html');

    await expect(page.getByRole('region', { name: 'Your bots', exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Notifications' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Inbox', exact: true })).toHaveCount(0);

    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await page.getByPlaceholder('Search bots, worktrees, projects, and pages').fill('Inbox');
    await page.getByRole('option', { name: /Notifications/ }).click();
    await expect(page.getByRole('heading', { name: 'Notifications' })).toBeVisible();
    await expect(page.getByText('Something needs a look').first()).toBeVisible();

    await expect.poll(() => tauriHost.getInvocations('exec_mark_notifications_read').length).toBeGreaterThan(0);
    await expect(page.getByRole('button', { name: 'Mark all as read' })).toBeVisible();

    const needsActionPill = page.getByRole('tab', { name: /Needs action/i });
    await needsActionPill.click();
    await expect.poll(() => tauriHost.getInvocations('exec_list_notifications').length).toBeGreaterThanOrEqual(2);
  });

  test('updates the Settings notification badge live and opens Voice configuration', async ({
    page,
    tauriHost,
  }) => {
    await page.goto('/console.html');

    await openSettings(page);
    const settingsRegion = page.getByRole('region', { name: 'Settings' });
    await expect(settingsRegion).toBeVisible();
    const notificationsTab = page.getByRole('tab', { name: 'Notifications', exact: true });
    await expect(notificationsTab).toHaveAccessibleDescription('1 unread');

    const baseRecord = structuredClone(tauriHost.state.notifications.records[0]!);
    tauriHost.state.notifications.records.push(
      { ...baseRecord, id: 'notif-2', readAtMs: null, resolvedAtMs: null },
      { ...baseRecord, id: 'notif-3', readAtMs: null, resolvedAtMs: null },
    );
    await tauriHost.emit('exec://notifications-changed', {});
    await expect(notificationsTab).toHaveAccessibleDescription('3 unread');

    await page.getByRole('tab', { name: 'Voice and dictation', exact: true }).click();
    await expect(settingsRegion.getByRole('heading', { name: 'Voice and dictation', exact: true })).toBeVisible();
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

  test('starts Voice, delivers a transcript once and ends the call', async ({ page, tauriHost }) => {
    await openRecoveryChat(page);
    const companion = await page.context().newPage();
    const frame = { width: 250, height: 120 };
    let state: unknown = null;
    tauriHost.overrideCommand('companion_state', async () => state);
    tauriHost.overrideCommand('companion_sync', async ({ state: next }) => {
      state = next;
      await tauriHost.emitTo('companion', 'companion://state', state);
    });
    tauriHost.overrideCommand('companion_menu', async ({ extra }) => {
      await companion.setViewportSize({ ...frame, height: frame.height + Number(extra) });
      return 'below';
    });
    tauriHost.overrideCommand('companion_action', async ({ action }) => {
      await tauriHost.emitTo('console', 'companion://action', action);
    });
    tauriHost.overrideCommand('companion_choose', async ({ kind, id }) => {
      await tauriHost.emitTo('console', 'companion://choose', { kind, id });
    });
    await companion.setViewportSize(frame);
    await companion.goto('/companion/?browser_label=companion');
    const composer = page.getByRole('textbox', { name: 'Task for coding agent' });
    await composer.focus();
    // The composer button and the title bar button are the same action; the composer's comes last.
    await page.getByRole('button', { name: 'Start voice' }).last().click();
    // While the Console is focused the call lives in its sidebar, not in the corner.
    await expect(page.locator('#sidebar-voice-dock')).toContainText('Listening');
    // The corner pill takes over as soon as another app is active.
    await tauriHost.emit('dock:changed', { docked: false });
    await expect(page.locator('#sidebar-voice-dock')).not.toContainText('Listening');
    const voice = companion.getByRole('group', { name: /^Voice call\./ });
    await expect(voice).toBeVisible();
    expect(await voice.boundingBox()).toMatchObject({ x: 8, y: 8, width: 234, height: 104 });
    expect(state).toMatchObject({ sessionState: 'listening' });
    expect(tauriHost.getInvocations('wake').at(-1)?.args).toEqual({ mode: 'hands_free' });
    const transcript = { messageId: 'voice-proof-1', text: 'Check the microphone privacy boundary.', createdAt: Date.now() };
    await tauriHost.emit('voice:transcript', transcript);
    await expect(page.getByText(`Processed: ${transcript.text}`, { exact: true })).toBeVisible();
    await tauriHost.emit('voice:transcript', transcript);
    expect(tauriHost.getInvocations('harness_session_send')).toHaveLength(1);
    expect(tauriHost.getInvocations('harness_session_send')[0]?.args).toMatchObject({
      conversation_id: 'conv-main', text: transcript.text, display_text: transcript.text,
    });
    await voice.getByTestId('destination-picker').click();
    const places = companion.getByRole('listbox', { name: 'Choose destination' });
    await places.getByRole('option', { name: 'exec-monorepo', exact: true }).click();
    await expect.poll(() => tauriHost.getInvocations('companion_choose').at(-1)?.args).toMatchObject({
      kind: 'place', id: expect.stringMatching(/^project:/),
    });
    await expect(places).toBeHidden();
    await voice.getByRole('button', { name: 'Mute microphone' }).click();
    await expect(voice.getByRole('button', { name: 'Unmute microphone' })).toHaveAttribute('aria-pressed', 'true');
    await voice.getByRole('button', { name: 'End call' }).click();
    await expect(voice).toBeHidden();
    await companion.close();
    await expect(page.getByRole('button', { name: 'Start voice' }).last()).toBeVisible();
    expect(tauriHost.getInvocations('end_session')).toHaveLength(1);
  });

  test('the desktop corner keeps a dictation failure visible after retry expires with Console mounted', async ({ page, tauriHost }) => {
    let state: unknown = null;
    const syncLaunchers: boolean[] = [];
    tauriHost.overrideCommand('companion_state', async () => state);
    tauriHost.overrideCommand('companion_sync', async ({ state: next, launcher }) => {
      state = next;
      syncLaunchers.push(Boolean(launcher));
      await tauriHost.emitTo('companion', 'companion://state', state);
    });
    tauriHost.overrideCommand('dictation_action', async ({ action }) => {
      if (action === 'dismiss') {
        await tauriHost.emitTo('console', 'dictation:pill', { pill: null });
        await tauriHost.emitTo('companion', 'dictation:pill', { pill: null });
      }
    });
    await openRecoveryChat(page);
    await tauriHost.emit('dock:changed', { docked: false });
    const companion = await page.context().newPage();
    await companion.setViewportSize({ width: 40, height: 32 });
    await companion.goto('/companion/?browser_label=companion');
    await expect(companion.getByRole('button', { name: 'Start voice', exact: true })).toBeVisible();

    await tauriHost.emitTo('companion', 'dictation:pill', { pill: 'transcribing' });
    await expect(companion.getByRole('status')).toHaveText('Writing what you said');
    await tauriHost.emitTo('companion', 'dictation:pill', { pill: 'failed' });
    await tauriHost.emit('error', { kind: 'dictation_failed', message: 'Dictation took too long. Try again.', transient: true });
    await expect(companion.getByRole('button', { name: 'Try dictation again' })).toBeVisible();
    await expect(toasts(page).locator('[data-exec-toast]')).toHaveCount(0);
    expect(syncLaunchers.at(-1)).toBe(true);

    await tauriHost.emitTo('companion', 'dictation:pill', { pill: 'failed_expired' });
    await tauriHost.emitTo('companion', 'companion://state', null);
    const dismiss = companion.getByRole('button', { name: 'Dismiss dictation error' });
    await expect(dismiss).toBeVisible();
    await expect(companion.getByRole('button', { name: 'Start voice', exact: true })).toHaveCount(0);
    await dismiss.click();
    expect(tauriHost.getInvocations('dictation_action').at(-1)?.args).toEqual({ action: 'dismiss' });
    await expect(companion.getByRole('button', { name: 'Start voice', exact: true })).toBeVisible();
    await companion.close();
  });

  test('clicking the desktop corner overlay starts Voice and opens VoiceCallPill while Console is unfocused', async ({ page, tauriHost }) => {
    await openRecoveryChat(page);
    await tauriHost.emit('dock:changed', { docked: false });

    const companion = await page.context().newPage();
    await companion.setViewportSize({ width: 250, height: 120 });
    await companion.goto('/companion/?browser_label=companion');

    const launcher = companion.getByRole('button', { name: 'Start voice', exact: true });
    await expect(launcher).toBeVisible();
    await launcher.click();

    const voice = companion.getByRole('group', { name: /^Voice call\./ });
    await expect(voice).toBeVisible();
    await expect(voice).toContainText('Listening');
    expect(await voice.boundingBox()).toMatchObject({ x: 8, y: 8, width: 234, height: 104 });
    await expect(page.locator('#sidebar-voice-dock')).not.toContainText('Listening');

    // Focusing Console docks into the left sidebar; blurring returns VoiceCallPill to the desktop.
    await tauriHost.emit('dock:changed', { docked: true });
    await expect(page.locator('#sidebar-voice-dock')).toContainText('Listening');
    await expect(voice).toBeHidden();

    await tauriHost.emit('dock:changed', { docked: false });
    await expect(voice).toBeVisible();
    await expect(page.locator('#sidebar-voice-dock')).not.toContainText('Listening');

    await voice.getByRole('button', { name: 'End call' }).click();
    await expect(voice).toBeHidden();
    await expect(launcher).toBeVisible();
    await companion.close();
  });

  test('shows Voice failure, retries the real command and clears recovery on idle', async ({ page, tauriHost }) => {
    await openRecoveryChat(page);
    await page.getByRole('textbox', { name: 'Task for coding agent' }).focus();
    await page.getByRole('button', { name: 'Start voice' }).last().click();
    await tauriHost.emit('error', {
      kind: 'voice_unavailable', message: "Voice isn't available right now. You can keep using text.", transient: false,
    });
    await tauriHost.emit('state:changed', { state: 'error', mode: null, session_id: null });
    await expect(toasts(page).getByText('Voice needs attention', { exact: true })).toBeVisible();
    await toasts(page).getByRole('button', { name: 'Try again', exact: true }).click();
    await expect.poll(() => tauriHost.getInvocations('retry_voice').length).toBe(1);
    await tauriHost.emit('state:changed', { state: 'idle', mode: null, session_id: null });
    await expect(toasts(page).getByText('Voice needs attention', { exact: true })).toBeHidden();
    await expect(page.getByRole('button', { name: 'Start voice' }).last()).toBeVisible();
  });
});
