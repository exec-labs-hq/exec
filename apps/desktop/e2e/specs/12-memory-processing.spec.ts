import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures/test.js';
import { toasts } from '../fixtures/toasts.js';

const CHAT = 'Ensure every unary IPC call uses invokeFinite.';
const SESSION = 'Session sess-1';
const FOUND = { finished_at: 1, suggested: 1, already_known: false, blocked_by_archive: false };

async function openMemory(page: Page) {
  await page.goto('/console.html');
  await page.getByRole('button', { name: /^Memory/i }).click();
}

async function openChat(page: Page) {
  await openMemory(page);
  await page.getByRole('tab', { name: 'Trajectories', exact: true }).click();
  await page.getByRole('button', { name: CHAT, exact: true }).click();
  await expect(page.getByText('Memory processing', { exact: true })).toBeVisible();
}

async function openProcessing(page: Page) {
  await openMemory(page);
  await page.getByRole('tab', { name: /Preview/i }).click();
  await page.getByRole('radio', { name: 'Processing', exact: true }).click();
}

const token = (page: Page, label: string) => page.locator('.astryx-token', { hasText: new RegExp(`^${label}$`) });

test('clicking Process shows a live status on the same page that survives leaving and a reload', async ({ page, tauriHost }) => {
  const chats = tauriHost.state.memory.processing;
  chats.set('traj-1', 'skipped');
  await openChat(page);
  await expect(token(page, 'Skipped')).toBeVisible();

  await page.getByRole('button', { name: `Process: ${SESSION}`, exact: true }).click();
  await expect(token(page, 'Waiting')).toBeVisible();
  await expect(page.getByText('Starts automatically.', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: `Process: ${SESSION}`, exact: true })).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath('chat-waiting.png') });

  chats.set('traj-1', 'processing', { stage: 'writing', progress: { done: 1, total: 3 }, can_skip: true });
  await expect(token(page, 'Processing')).toBeVisible({ timeout: 8_000 });
  await expect(page.getByText('Writing a suggestion.', { exact: true })).toBeVisible();
  await expect(page.getByText('1 of 3', { exact: true })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('chat-processing.png') });

  await openChat(page); // a full reload, then the same chat again
  await expect(token(page, 'Processing')).toBeVisible();
  await page.getByRole('button', { name: 'Trajectories', exact: true }).click();
  await expect(token(page, 'Processing')).toBeVisible();
  await page.getByRole('button', { name: CHAT, exact: true }).click();
  await expect(token(page, 'Processing')).toBeVisible();

  chats.set('traj-1', 'done', { result: FOUND });
  await expect(token(page, 'Done')).toBeVisible({ timeout: 8_000 });
  await expect(page.getByText('1 suggestion waiting for review.', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: `Review: ${SESSION}`, exact: true })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('chat-done.png') });
});

test('a chat waiting for the schedule shows Waiting with no button in the list, and can be started early on its page', async ({ page, tauriHost }) => {
  tauriHost.state.memory.processing.set('traj-1', 'waiting', { can_process: true, can_skip: true });
  await openMemory(page);
  await page.getByRole('tab', { name: 'Trajectories', exact: true }).click();
  await expect(token(page, 'Waiting')).toBeVisible();
  await expect(page.getByRole('button', { name: /^Process/ })).toHaveCount(0);
  await expect(page.getByText('Not processed')).toHaveCount(0);
  await page.getByRole('button', { name: CHAT, exact: true }).click();
  await expect(page.getByRole('button', { name: `Process now: ${SESSION}`, exact: true })).toBeVisible();
});

test('Process from the Trajectories list shows the same status in the row and on the chat', async ({ page, tauriHost }) => {
  tauriHost.state.memory.processing.set('traj-1', 'skipped');
  await openMemory(page);
  await page.getByRole('tab', { name: 'Trajectories', exact: true }).click();
  await expect(token(page, 'Skipped')).toBeVisible();
  await page.getByRole('button', { name: `Process: ${CHAT}`, exact: true }).click();
  await expect(token(page, 'Waiting')).toBeVisible();
  await expect(page.getByRole('button', { name: `Process: ${CHAT}`, exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: CHAT, exact: true }).click();
  await expect(token(page, 'Waiting')).toBeVisible();
  expect(tauriHost.getInvocations('memory_trajectory_process')).toHaveLength(1);
});

test('a chat that could not finish can be retried or skipped, and Skip keeps saved memories', async ({ page, tauriHost }) => {
  const notes = structuredClone(tauriHost.state.memory.notes);
  await openChat(page);
  await expect(token(page, "Couldn't finish")).toBeVisible();
  await expect(page.getByText("We couldn't use the answer from this check.", { exact: true })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('chat-failed.png') });
  await page.getByRole('button', { name: `Skip: ${SESSION}`, exact: true }).click();
  await expect(token(page, 'Skipped')).toBeVisible();
  await expect(page.getByRole('button', { name: `Process: ${SESSION}`, exact: true })).toBeVisible();
  expect(tauriHost.state.memory.notes).toEqual(notes);
});

test('an unconfirmed result explains the risk and offers no retry', async ({ page, tauriHost }) => {
  tauriHost.state.memory.processing.set('traj-1', 'couldnt_finish', { reason: 'idempotency_outcome_unknown' });
  await openChat(page);
  await expect(page.getByText(/This check may have used credits/)).toBeVisible();
  await expect(page.getByRole('button', { name: /^Try again/ })).toHaveCount(0);
  await page.getByRole('button', { name: `Skip: ${SESSION}`, exact: true }).click();
  await expect(token(page, 'Skipped')).toBeVisible();
  await expect(page.getByRole('button', { name: /^Process/ })).toHaveCount(0);
});

test('a blocked chat sends the person to the settings that fix it', async ({ page, tauriHost }) => {
  tauriHost.state.memory.processing.set('traj-1', 'needs_you', { reason: 'writer_signed_out' });
  await openChat(page);
  await expect(token(page, 'Needs you')).toBeVisible();
  await expect(page.getByText('Sign in to your memory agent to continue.', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: `Open settings: ${SESSION}`, exact: true })).toBeVisible();
});

test('the Processing screen groups chats, shows results and Exec work, and links back to the chat', async ({ page, tauriHost }) => {
  const fake = tauriHost.state.memory.processing;
  fake.addBackground({ id: 'import', kind: 'source', title: 'Codex', harness_id: 'codex', state: 'failed', blocked_reason: 'File exceeds maximum size limit of 1 bytes: /private/path' });
  await openProcessing(page);
  await expect(page.getByRole('heading', { name: 'Needs you', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Exec', exact: true })).toBeVisible();
  await expect(page.getByText('The saved chat history is too large to import safely.', { exact: true })).toBeVisible();
  await expect(page.getByText('/private/path')).toHaveCount(0);
  await expect(page.getByText('Memory agent: Codex - 1 of 10 daily runs', { exact: true })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('processing-screen.png') });

  await page.getByRole('button', { name: 'Open session sess-1', exact: true }).click();
  await expect(page.getByText('Memory processing', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Processing', exact: true }).click();
  await expect(page.getByRole('radio', { name: 'Processing', exact: true })).toBeChecked();

  fake.set('traj-1', 'done', { result: FOUND });
  await expect(page.getByRole('heading', { name: 'Recently finished', exact: true })).toBeVisible({ timeout: 12_000 });
  await expect(page.getByText('1 suggestion waiting for review.', { exact: true })).toBeVisible();
});

test('an import failure does not hide saved sessions or their activity', async ({ page, tauriHost }) => {
  tauriHost.state.memory.processing.set('traj-1', 'skipped');
  tauriHost.state.memory.processing.addBackground({ id: 'import', kind: 'source', title: 'Codex', harness_id: 'codex', state: 'failed', blocked_reason: 'unsupported_schema' });
  await openProcessing(page);
  await expect(page.getByText("This agent's chat history format isn't supported yet.", { exact: true })).toBeVisible();
  await page.getByRole('tab', { name: 'Trajectories', exact: true }).click();
  await page.getByRole('button', { name: CHAT, exact: true }).click();
  await expect(page.getByText('Checked client.ts timeout handling.', { exact: true })).toBeVisible();
});

test('a failed start is explained in plain words on a narrow screen without overflow', async ({ page, tauriHost }) => {
  tauriHost.state.memory.processing.set('traj-1', 'skipped');
  tauriHost.overrideCommand('memory_trajectory_process', async () => {
    throw { code: 'unavailable', message: 'private implementation detail', retryable: true };
  });
  await page.emulateMedia({ colorScheme: 'dark' });
  await openChat(page);
  await page.setViewportSize({ width: 820, height: 844 });
  await page.getByRole('button', { name: `Process: ${SESSION}`, exact: true }).click();
  await expect(toasts(page).getByText("Couldn't start processing. Please try again.", { exact: true })).toBeVisible();
  await expect(page.getByText('private implementation detail')).toHaveCount(0);
  await expect(page.getByRole('button', { name: `Process: ${SESSION}`, exact: true })).toBeEnabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);
  await page.screenshot({ path: test.info().outputPath('chat-narrow-failure.png') });
});
