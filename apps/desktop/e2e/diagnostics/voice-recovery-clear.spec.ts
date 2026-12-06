import { expect, test } from '../fixtures/test.js';
import { openRecoveryChat } from '../specs/recovery-helpers.js';
import { toasts } from '../fixtures/toasts.js';

// Replays 13-notifications-and-voice "shows Voice failure, retries ... clears recovery on idle". When the toast
// stays after the idle event, prints which error it shows and which host calls ran, to find what re-raised it.
test('Voice failure toast clears on idle after Try again', async ({ page, tauriHost }, testInfo) => {
  const calls: string[] = [];
  await openRecoveryChat(page);
  await page.getByRole('textbox', { name: 'Task for coding agent' }).focus();
  await page.getByRole('button', { name: 'Start voice' }).last().click();
  await tauriHost.emit('error', { kind: 'voice_unavailable', message: "Voice isn't available right now. You can keep using text.", transient: false });
  await tauriHost.emit('state:changed', { state: 'error', mode: null, session_id: null });
  await expect(toasts(page).getByText('Voice needs attention', { exact: true })).toBeVisible();
  const shown = async () => (await toasts(page).innerText().catch(() => '')).replace(/\s+/g, ' ');
  calls.push(`before retry: ${await shown()}`);
  await toasts(page).getByRole('button', { name: 'Try again', exact: true }).click();
  await expect.poll(() => tauriHost.getInvocations('retry_voice').length).toBe(1);
  calls.push(`after retry_voice: ${await shown()}`);
  await tauriHost.emit('state:changed', { state: 'idle', mode: null, session_id: null });
  const t0 = Date.now();
  const gone = await expect(toasts(page).getByText('Voice needs attention', { exact: true })).toBeHidden({ timeout: 4_000 }).then(() => true, () => false);
  if (!gone) {
    const names = ['wake', 'retry_voice', 'get_state', 'voice_input_state'].map((n) => `${n}=${tauriHost.getInvocations(n).length}`);
    console.log(`VOICE_PROBE ${JSON.stringify({ calls, stillShown: await shown(), names, waitedMs: Date.now() - t0 })}`);
  }
  await testInfo.attach('calls', { body: JSON.stringify(calls), contentType: 'application/json' });
  expect(gone).toBe(true);
});
