import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures/test.js';

/**
 * Chrome details that only the real stylesheet can prove: unit tests render without Tailwind.
 */
async function openPreview(page: Page) {
  await page.goto('/console.html');
  await page.getByRole('button', { name: /^Memory/i }).click();
  await page.getByRole('tab', { name: /Preview/i }).click();
}

test('the last suggested lesson has no divider under it, only the card border', async ({ page, tauriHost }) => {
  const { candidate } = tauriHost.state.memory.candidateDetail;
  const lessons = ['First lesson', 'Second lesson', 'Last lesson'].map((title, index) => ({ ...structuredClone(candidate), id: `c${index}`, title }));
  tauriHost.overrideCommand('memory_candidate_list', async () => ({ candidates: lessons, next_cursor: null }));
  await openPreview(page);
  await expect(page.getByText('Last lesson', { exact: true })).toBeVisible();
  const widths = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('section button')].filter((button) => button.querySelector('h3'));
    return rows.map((row) => `${getComputedStyle(row).borderTopWidth}/${getComputedStyle(row).borderBottomWidth}`);
  });
  // Rows after the first carry the hairline above them. None carries one below.
  expect(widths).toEqual(['0px/0px', '1px/0px', '1px/0px']);
});

test('hovering Back shows a rounded chip with room around the label, not a bare box on the text', async ({ page }) => {
  await page.goto('/console.html');
  await page.getByRole('button', { name: /^Memory/i }).click();
  await page.getByRole('tab', { name: 'Trajectories', exact: true }).click();
  await page.locator('h3 button').first().click();
  const back = page.getByRole('button', { name: 'Trajectories', exact: true });
  await back.hover();
  const style = await back.evaluate((element) => {
    const css = getComputedStyle(element);
    return { height: css.height, paddingLeft: css.paddingLeft, paddingRight: css.paddingRight, radius: css.borderTopLeftRadius, wash: css.backgroundImage };
  });
  expect(style).toMatchObject({ height: '28px', paddingLeft: '8px', paddingRight: '8px' });
  expect(parseFloat(style.radius)).toBeGreaterThan(0);
  expect(style.wash).toContain('linear-gradient');
});

test('trajectory event inspector uses sentence-case labels and light-theme surface tokens instead of uppercase or dark-only fills', async ({ page }) => {
  await page.goto('/console.html');
  await page.evaluate(() => {
    document.documentElement.setAttribute('data-theme', 'light');
  });
  await page.getByRole('button', { name: /^Memory/i }).click();
  await page.getByRole('tab', { name: 'Trajectories', exact: true }).click();
  await page.locator('h3 button').first().click();
  await page.getByRole('button', { name: 'Expand all', exact: true }).click();

  const heading = page.getByText('Assistant response', { exact: true });
  await expect(heading).toBeVisible();
  const inspectorChrome = await heading.evaluate((element) => {
    const pre = element.closest('div')?.parentElement?.querySelector('pre');
    return {
      textTransform: getComputedStyle(element).textTransform,
      preBackground: pre ? getComputedStyle(pre).backgroundColor : null,
      expectedSidebar: (() => {
        // Resolve the token itself, so the check follows the theme instead of one hard-coded color.
        const probe = document.createElement('div');
        probe.style.backgroundColor = 'var(--sidebar)';
        document.body.appendChild(probe);
        const color = getComputedStyle(probe).backgroundColor;
        probe.remove();
        return color;
      })(),
    };
  });
  expect(inspectorChrome.textTransform).toBe('none');
  // The inspector sits on the light theme's --sidebar token, never a dark-only black/40 wash.
  expect(inspectorChrome.expectedSidebar).toMatch(/^rgb\(2[0-9]{2}, 2[0-9]{2}, 2[0-9]{2}\)$/);
  expect(inspectorChrome.preBackground).toBe(inspectorChrome.expectedSidebar);
});
