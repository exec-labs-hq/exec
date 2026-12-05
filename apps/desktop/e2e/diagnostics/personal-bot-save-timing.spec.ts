import { expect, test } from '../fixtures/test.js';
import { appendInMonaco, pressSave } from '../specs/helpers/workspace-files.js';

// Records what happens between a Monaco edit and the save command, to find out why 20-personal-bots
// sometimes sees an unsaved tab and no personal_resource_save call. It replays that test's steps
// without waiting between the edit and the save, then samples every 10 ms.
interface Probe {
  keydownAt?: number;
  dirtyAtKeydown?: boolean;
  reachedBubble?: boolean;
  defaultPreventedAtBubble?: boolean;
  editorTextLength?: number;
  editorFocused?: boolean;
}

test('Monaco edit, dirty state and save call timing', async ({ page, tauriHost }, testInfo) => {
  await page.goto('/console.html');
  await page.getByRole('button', { name: 'New bot', exact: true }).click();
  const setup = page.getByRole('dialog', { name: 'Create bot', exact: true });
  await setup.getByLabel('Name', { exact: true }).fill('Workspace Bot');
  await setup.getByRole('button', { name: 'Create bot', exact: true }).click();
  await expect(setup).toBeHidden();
  await page.getByRole('button', { name: 'New resource', exact: true }).click();
  await page.getByRole('menuitem', { name: 'New markdown', exact: true }).click();
  await expect(page.getByRole('tab', { name: 'Document: Untitled.md', exact: true })).toBeVisible();

  await page.evaluate(() => {
    const w = window as unknown as { __saveProbe: Probe };
    w.__saveProbe = {};
    const isSave = (e: KeyboardEvent): boolean => (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's';
    // Capture runs before Monaco sees the key. Bubble only runs if Monaco did not stop the event.
    window.addEventListener('keydown', (e) => {
      if (!isSave(e)) return;
      const tabs = Array.from(document.querySelectorAll('[role="tab"]'));
      w.__saveProbe = {
        keydownAt: performance.now(),
        dirtyAtKeydown: tabs.some((t) => /unsaved/i.test(t.getAttribute('aria-label') ?? '') || (t.textContent ?? '').includes('●')),
        editorTextLength: document.querySelector('.monaco-editor .view-lines')?.textContent?.length ?? -1,
        editorFocused: Boolean(document.activeElement?.closest('.monaco-editor')),
        reachedBubble: false,
      };
    }, true);
    window.addEventListener('keydown', (e) => {
      if (isSave(e)) w.__saveProbe = { ...w.__saveProbe, reachedBubble: true, defaultPreventedAtBubble: e.defaultPrevented };
    }, false);
  });

  const started = Date.now();
  await appendInMonaco(page, '# Private Bot notes');
  const edited = Date.now() - started;
  await pressSave(page);
  const pressed = Date.now() - started;

  let dirtySeen: number | null = null;
  let saveSeen: number | null = null;
  while (Date.now() - started < 8_000 && saveSeen === null) {
    const elapsed = Date.now() - started;
    if (dirtySeen === null && (await page.getByRole('tab', { name: /unsaved changes/ }).count()) > 0) dirtySeen = elapsed;
    if (tauriHost.getInvocations('personal_resource_save').length > 0) saveSeen = elapsed;
    else await page.waitForTimeout(10);
  }
  const probe = await page.evaluate(() => (window as unknown as { __saveProbe: Probe }).__saveProbe);
  const record = { editedMs: edited, pressedMs: pressed, dirtySeenMs: dirtySeen, saveSeenMs: saveSeen, probe };
  console.log(`SAVE_PROBE ${JSON.stringify(record)}`);
  await testInfo.attach('save-timing', { body: JSON.stringify(record, null, 2), contentType: 'application/json' });
  expect(saveSeen, `no save call within 8 s: ${JSON.stringify(record)}`).not.toBeNull();
});
