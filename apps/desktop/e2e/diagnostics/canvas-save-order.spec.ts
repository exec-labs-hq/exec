import { expect, test } from '../fixtures/test.js';
import { createCanvas, drawFrame, openMainWorktree } from '../specs/studio-helpers.js';

// Records the order of focus, click and host calls around "rename, then Save" on a new canvas, to find why
// 08a-canvas-editing-and-sync sometimes sees no studio_project_publish_draft call on Linux WebKit.
test('rename then Save: event and host call order', async ({ page, tauriHost }, testInfo) => {
  const consoleLines: string[] = [];
  page.on('console', (m) => { if (m.type() !== 'debug') consoleLines.push(`${m.type()}: ${m.text().slice(0, 300)}`); });
  await openMainWorktree(page);
  await createCanvas(page);
  await drawFrame(page, tauriHost);
  await page.getByRole('button', { name: 'Untitled canvas', exact: true }).click();
  await page.getByRole('textbox', { name: 'Canvas title' }).fill('Marketing Landing Page');
  await page.evaluate(() => {
    const w = window as unknown as { __order: string[] };
    w.__order = [];
    const note = (what: string) => w.__order.push(`${Math.round(performance.now())} ${what}`);
    for (const type of ['mousedown', 'mouseup', 'click', 'focusout', 'focusin'] as const) {
      document.addEventListener(type, (e) => {
        const el = e.target as HTMLElement | null;
        note(`${type} ${el?.getAttribute?.('aria-label') ?? el?.tagName}`);
      }, true);
    }
  });
  const edit = tauriHost.holdCommand('studio_project_edit');
  await page.getByRole('button', { name: 'Save canvas' }).click();
  await edit.waitForCall;
  edit.release();
  await page.waitForTimeout(3_000);
  const order = await page.evaluate(() => (window as unknown as { __order: string[] }).__order);
  const host = ['studio_project_edit', 'studio_project_publish_draft', 'studio_project_close', 'studio_project_list']
    .map((n) => `${n}=${tauriHost.getInvocations(n).length}`);
  const state = {
    order, host, consoleLines,
    saveButton: await page.getByRole('button', { name: 'Save canvas' }).count(),
    titleInput: await page.getByRole('textbox', { name: 'Canvas title' }).count(),
  };
  console.log(`SAVE_ORDER ${JSON.stringify(state)}`);
  await testInfo.attach('order', { body: JSON.stringify(state, null, 2), contentType: 'application/json' });
  expect(tauriHost.getInvocations('studio_project_publish_draft')).toHaveLength(1);
});
