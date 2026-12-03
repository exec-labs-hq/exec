import type { Page } from '@playwright/test';
import type { VoiceHistoryEntry } from '../../ui/platform/tauri/voice-history.js';
import { expect, test } from '../fixtures/test.js';
import { toasts } from '../fixtures/toasts.js';
import { voiceHistoryFixturePage } from '../host/voice-history-handlers.js';

const handoff = 'Draft the release handoff for the desktop team.';
const reminder = 'Remind me to review the export window tomorrow.';

function seedEntries(now = Date.now()): VoiceHistoryEntry[] {
  return [
    { id: 'dictation-1', kind: 'dictation', text: handoff, createdAt: now, appName: 'Notes' },
    { id: 'voice-1', kind: 'voice', text: reminder, createdAt: now - 60_000, appName: 'Exec' },
  ];
}

async function openHistory(page: Page): Promise<void> {
  await page.goto('/console.html');
  await page.getByRole('button', { name: 'Voice history', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Voice history', exact: true })).toBeVisible();
}

const transcriptResults = (page: Page) => page.getByRole('region', { name: 'Transcripts', exact: true });
const historyRow = (page: Page, text: string) => transcriptResults(page).getByRole('listitem').filter({ hasText: text });

test('keeps visible transcripts during search and refreshes the applied query after a new entry', async ({ page, tauriHost }) => {
  const latest = 'Add the QA notes to the release handoff.';
  const history = tauriHost.state.voiceHistory;
  history.entries = seedEntries();
  await openHistory(page);
  await expect(historyRow(page, handoff)).toBeVisible();
  await expect(historyRow(page, reminder)).toBeVisible();

  const pending = tauriHost.holdCommand('voice_history_list');
  try {
    await page.getByRole('textbox', { name: 'Search transcripts' }).fill('handoff');
    await expect(transcriptResults(page)).toHaveAttribute('aria-busy', 'true');
    await expect(historyRow(page, reminder)).toBeVisible();
  } finally {
    pending.release();
  }
  await expect(historyRow(page, reminder)).toHaveCount(0);
  await expect(historyRow(page, handoff)).toBeVisible();
  expect(tauriHost.getInvocations('voice_history_list').at(-1)?.args).toMatchObject({
    userId: tauriHost.state.fapi.userId,
    query: { search: 'handoff' },
  });

  history.entries.unshift({ id: 'dictation-2', kind: 'dictation', text: latest, createdAt: Date.now() + 1, appName: 'Notes' });
  await tauriHost.emitTo('console', 'voice-history:changed', null);
  await expect(historyRow(page, latest)).toBeVisible();
  await expect(historyRow(page, reminder)).toHaveCount(0);
});

test('opens the full row and supports keyboard copy and deletion in a narrow light Console', async ({ page, tauriHost }) => {
  const long = `長い文字列はここで読み返せます。${'確認記録'.repeat(48)}`;
  tauriHost.state.voiceHistory.entries = seedEntries().map((entry) => (
    entry.kind === 'dictation' ? { ...entry, text: long, appName: 'Visual Studio Code' } : entry
  ));
  await page.setViewportSize({ width: 480, height: 800 });
  await page.addInitScript(() => {
    localStorage.setItem('exec.appearance', 'light');
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: async (text: string) => {
        if (document.documentElement.dataset.failClipboard === 'true') throw new Error('fixture-private-clipboard-diagnostic');
        document.documentElement.dataset.copiedTranscript = text;
      },
    } });
  });
  await openHistory(page);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  const first = historyRow(page, long);
  const open = first.getByRole('button', { name: /^Open transcript 1, Dictation,/ });
  const copy = first.getByRole('button', { name: /^Copy transcript 1, Dictation,/ });
  const remove = first.getByRole('button', { name: /^Delete transcript 1, Dictation,/ });
  await expect(open).toBeVisible();
  await expect(copy).toHaveAccessibleName(/Visual Studio Code/);
  expect(await transcriptResults(page).evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);

  await first.click({ position: { x: 12, y: 12 } });
  const detail = page.getByRole('dialog', { name: 'Dictation transcript', exact: true });
  await expect(detail.getByText(long, { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(detail).toBeHidden();
  await expect(open).toBeFocused();

  await copy.press('Enter');
  await expect(page.locator('html')).toHaveAttribute('data-copied-transcript', long);
  await expect(toasts(page).getByText('Transcript copied', { exact: true })).toBeVisible();
  await page.locator('html').evaluate((element) => { element.dataset.failClipboard = 'true'; });
  await copy.press('Enter');
  await expect(toasts(page).getByText("Couldn't copy the transcript. Try again.", { exact: true })).toBeVisible();
  await expect(toasts(page).getByText('fixture-private-clipboard-diagnostic')).toHaveCount(0);

  await remove.press('Enter');
  const confirmation = page.getByRole('alertdialog', { name: 'Delete this transcript?', exact: true });
  await expect(confirmation).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(remove).toBeFocused();
  expect(tauriHost.getInvocations('voice_history_delete')).toHaveLength(0);
  await remove.press('Enter');
  await confirmation.getByRole('button', { name: 'Delete transcript', exact: true }).click();
  await expect(first).toHaveCount(0);
  await expect(historyRow(page, reminder).getByRole('button', { name: /^Open transcript 1, Voice,/ })).toBeFocused();
  expect(tauriHost.getInvocations('voice_history_delete').at(-1)?.args).toMatchObject({ id: 'dictation-1' });
});

test('recovers from a list error and follows a tied cursor in both directions', async ({ page, tauriHost }) => {
  const createdAt = Date.now();
  const history = tauriHost.state.voiceHistory;
  // Adjacent pages share the same timestamp, so the cursor must also carry the final ID.
  history.entries = Array.from({ length: 41 }, (_, index) => ({
    id: `entry-${String(index).padStart(2, '0')}`, kind: 'voice', text: `Review note ${index}.`, createdAt, appName: 'Exec',
  }));
  let unavailable = true;
  tauriHost.overrideCommand('voice_history_list', ({ query }) => {
    if (unavailable) throw new Error('fixture-private-storage-diagnostic');
    return voiceHistoryFixturePage(history, query as Parameters<typeof voiceHistoryFixturePage>[1]);
  });

  await openHistory(page);
  const results = transcriptResults(page);
  const retry = results.getByRole('button', { name: 'Try again', exact: true });
  await expect(retry).toBeVisible();
  await expect(toasts(page).getByText("Couldn't load voice history", { exact: true })).toBeVisible();
  await expect(toasts(page).getByText('fixture-private-storage-diagnostic')).toHaveCount(0);
  unavailable = false;
  await retry.click();
  await expect(historyRow(page, 'Review note 40.')).toBeVisible();
  await expect(historyRow(page, 'Review note 0.')).toHaveCount(0);

  await page.getByRole('button', { name: 'Older transcripts', exact: true }).click();
  await expect(historyRow(page, 'Review note 0.')).toBeVisible();
  await expect(results).toBeFocused();
  expect(tauriHost.getInvocations('voice_history_list').at(-1)?.args).toMatchObject({
    query: { cursor: { createdAt, id: 'entry-01' } },
  });
  await expect(page.getByRole('combobox', { name: 'Filter by app', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Newer transcripts', exact: true }).click();
  await expect(historyRow(page, 'Review note 40.')).toBeVisible();
  await expect(results).toBeFocused();
});

test('pauses saving without deleting history and clears existing transcripts only after confirmation', async ({ page, tauriHost }) => {
  tauriHost.state.voiceHistory.entries = seedEntries();
  await openHistory(page);
  await expect(historyRow(page, handoff)).toBeVisible();
  await page.getByRole('button', { name: 'Voice settings', exact: true }).click();
  const settings = page.getByRole('region', { name: 'Settings', exact: true });
  const saving = settings.getByRole('switch', { name: 'Save voice history', exact: true });
  const clear = settings.getByRole('button', { name: 'Clear history', exact: true });
  await expect(saving).toBeChecked();
  await saving.press('Space');
  await expect(saving).not.toBeChecked();
  expect(tauriHost.getInvocations('voice_history_set_enabled').at(-1)?.args).toMatchObject({
    userId: tauriHost.state.fapi.userId,
    enabled: false,
  });
  await openHistory(page);
  await expect(historyRow(page, handoff)).toBeVisible();

  await page.getByRole('button', { name: 'Voice settings', exact: true }).click();
  await clear.click();
  const confirmation = page.getByRole('alertdialog', { name: 'Clear voice history?', exact: true });
  await expect(confirmation).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(confirmation).toBeHidden();
  expect(tauriHost.getInvocations('voice_history_clear')).toHaveLength(0);
  await clear.click();
  await confirmation.getByRole('button', { name: 'Clear history', exact: true }).click();
  await expect(confirmation).toBeHidden();
  expect(tauriHost.getInvocations('voice_history_clear').at(-1)?.args).toMatchObject({ userId: tauriHost.state.fapi.userId });
  await openHistory(page);
  await expect(historyRow(page, handoff)).toHaveCount(0);
  await expect(page.getByText('Voice history is paused', { exact: true })).toBeVisible();
});
