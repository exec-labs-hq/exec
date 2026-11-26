import { expect, test } from '../fixtures/test.js';
import { openRecoveryChat } from './recovery-helpers.js';
import { seedRecoveryScaleConversation } from './recovery-scale-seed.js';
import { expandTreeFolder, openFilesPanel } from './helpers/workspace-files.js';
import { MULTILINGUAL_DOCUMENTS, SCALE_FOLDER, seedRecoveryWorkspaceScale } from './recovery-scale-workspace.js';
import { openSettings } from './support/account-menu.js';

const FORBIDDEN_JARGON = /\b(sidecar|local service|handshake|transport|rejected|bridge)\b/i;

test.describe('Paged History Scale, Astryx Token Hygiene & Copy Invariants', () => {
  test('keeps a 603-file folder and 27 restored document tabs scrollable and usable', async ({ page, tauriHost }) => {
    await seedRecoveryWorkspaceScale(page, tauriHost);
    await openFilesPanel(page);
    // Restored Markdown tabs mount before their saved file content is hydrated.
    await page.getByRole('button', { name: 'Preview', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Scale document 1', exact: true })).toBeVisible();
    const strip = page.getByRole('tablist', { name: 'Open chats and files', exact: true });
    await expect(strip.getByRole('tab', { name: /^scale-note-\d{3}\.md, markdown document$/ })).toHaveCount(24);
    expect(await strip.evaluate((el) => el.scrollWidth)).toBeGreaterThan(await strip.evaluate((el) => el.clientWidth));
    await expect(page.getByRole('button', { name: 'scale-note-600.md', exact: true })).toHaveCount(0);
    await expandTreeFolder(page, SCALE_FOLDER);
    await expect(page.getByRole('button', { name: /^scale-note-\d{3}\.md$/ })).toHaveCount(600);
    const folder = page.getByRole('button', { name: SCALE_FOLDER, exact: true });
    const fileScroller = page.locator('div.overflow-y-auto').filter({ has: folder }).last();
    expect(await fileScroller.evaluate((el) => el.scrollHeight)).toBeGreaterThan(await fileScroller.evaluate((el) => el.clientHeight));
    const lastFile = page.getByRole('button', { name: 'scale-note-600.md', exact: true });
    await lastFile.scrollIntoViewIfNeeded();
    await expect.poll(() => fileScroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    await lastFile.click();
    await expect(page.getByRole('heading', { name: 'Scale document 600', exact: true })).toBeVisible();
    await expect(strip.getByRole('tab', { name: 'scale-note-600.md, markdown document', exact: true })).toHaveAttribute('aria-selected', 'true');
    await strip.getByRole('tab', { name: 'scale-note-001.md, markdown document', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Scale document 1', exact: true })).toBeVisible();
    expect(await strip.getByRole('tab').count()).toBeLessThanOrEqual(30);
  });

  test('renders CJK, Arabic, Tamil and emoji documents without expanding the workspace', async ({ page, tauriHost }) => {
    await seedRecoveryWorkspaceScale(page, tauriHost);
    await openFilesPanel(page);
    const strip = page.getByRole('tablist', { name: 'Open chats and files', exact: true });
    for (const entry of MULTILINGUAL_DOCUMENTS) {
      const tab = strip.getByRole('tab', { name: `${entry.name}, markdown document`, exact: true });
      await tab.click();
      await expect(tab).toHaveAttribute('aria-selected', 'true');
      await page.getByRole('button', { name: 'Preview', exact: true }).click();
      await expect(page.getByRole('heading', { name: entry.heading, exact: true })).toBeVisible();
      await expect(page.getByText(entry.text, { exact: true })).toBeVisible();
      const layout = await page.evaluate(() => ({ width: document.documentElement.clientWidth, content: document.documentElement.scrollWidth }));
      expect(layout.content).toBeLessThanOrEqual(layout.width + 1);
      const bounds = await tab.evaluate((el) => ({ tab: el.getBoundingClientRect().toJSON(), strip: el.closest('[role="tablist"]')!.getBoundingClientRect().toJSON() }));
      expect(bounds.tab.left).toBeGreaterThanOrEqual(bounds.strip.left - 1);
      expect(bounds.tab.right).toBeLessThanOrEqual(bounds.strip.right + 1);
    }
    await expect.poll(() => strip.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
  });

  test('bounds the initial history DOM to the native page, scrolls and loads earlier distinct turns', async ({
    page,
    tauriHost,
  }) => {
    const source = await seedRecoveryScaleConversation(tauriHost);
    expect(source.turns).toHaveLength(1200);
    await openRecoveryChat(page);
    await expect(page.getByText('Scale response #1200: confirmed bounded layout and readable history.', { exact: true })).toBeVisible();
    const rows = page.getByRole('region', { name: 'Coding task', exact: true });
    await expect(rows).toHaveCount(500);
    expect(await rows.count()).toBeLessThan(source.turns.length);
    await expect(page.getByText('Scale request #1', { exact: true })).toHaveCount(0);
    const scroller = page.locator('.thread-scroller');
    await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    expect(await scroller.evaluate((el) => el.scrollHeight)).toBeGreaterThan(await scroller.evaluate((el) => el.clientHeight));
    await scroller.evaluate((el) => { el.scrollTop = 0; });
    await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBe(0);
    const anchor = page.getByText('Scale request #701', { exact: true });
    const anchorTop = await anchor.evaluate((el) => Math.round(el.getBoundingClientRect().top));
    await page.getByRole('button', { name: 'Load earlier activity' }).click();
    await expect(rows).toHaveCount(600);
    await expect(page.getByText('Scale request #601', { exact: true })).toHaveCount(1);
    expect(tauriHost.getInvocations('harness_conversation_snapshot').at(-1)?.args).toMatchObject({
      conversation_id: 'conv-main', before_sequence: 1401, limit: 200,
    });
    await expect.poll(async () => Math.abs(await anchor.evaluate((el) => Math.round(el.getBoundingClientRect().top)) - anchorTop)).toBeLessThanOrEqual(2);

    const layoutCheck = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(layoutCheck.scrollWidth).toBeLessThanOrEqual(layoutCheck.clientWidth + 1);
  });

  test('enforces Astryx design token & copy invariants (no em-dash, no forbidden jargon) across primary surfaces', async ({
    page,
  }) => {
    await page.goto('/console.html');
    await expect(page.getByRole('region', { name: 'Your bots', exact: true })).toBeVisible();

    const surfaces = [
      async () => {},
      async () => {
        await page.getByRole('button', { name: /^Memory/i }).click();
        await expect(page.getByRole('heading', { name: 'Memory' })).toBeVisible();
      },
      async () => {
        await page.getByRole('button', { name: /^Plans/i }).click();
        await expect(page.getByRole('heading', { name: 'Plans' })).toBeVisible();
      },
      async () => {
        await page.getByRole('button', { name: /^Loops/i }).click();
        await expect(page.getByRole('heading', { name: 'Loops' })).toBeVisible();
      },
      async () => {
        await openSettings(page);
        await expect(page.getByRole('region', { name: 'Settings' })).toBeVisible();
      },
    ];

    for (const visit of surfaces) {
      await visit();
      const text = await page.locator('body').innerText();
      expect(text).not.toMatch(FORBIDDEN_JARGON);
      expect(text).not.toContain('\u2014');
    }

    const theme = await page.evaluate(() => {
      const root = getComputedStyle(document.documentElement);
      const card = document.querySelector<HTMLElement>('[role="region"][aria-label="Settings"] .rounded-card');
      if (!card) throw new Error('The Settings card must be rendered');
      const cardStyle = getComputedStyle(card);
      const colorProbe = document.createElement('div');
      colorProbe.style.borderTop = '1px solid var(--border)';
      colorProbe.style.borderRadius = 'var(--radius-card)';
      document.body.appendChild(colorProbe);
      const expected = getComputedStyle(colorProbe);
      const result = {
        background: root.getPropertyValue('--background').trim(),
        border: root.getPropertyValue('--border').trim(),
        radius: cardStyle.borderTopLeftRadius,
        expectedRadius: expected.borderTopLeftRadius,
        borderColor: cardStyle.borderTopColor,
        expectedBorderColor: expected.borderTopColor,
        inlineStyle: card.getAttribute('style') ?? '',
      };
      colorProbe.remove();
      return result;
    });
    expect(theme.background).not.toBe('');
    expect(theme.border).not.toBe('');
    expect(theme.radius).toBe(theme.expectedRadius);
    expect(parseFloat(theme.radius)).toBeGreaterThan(0);
    expect(theme.borderColor).toBe(theme.expectedBorderColor);
    expect(theme.inlineStyle).not.toMatch(/#[\da-f]{3,8}\b/i);
  });
});
