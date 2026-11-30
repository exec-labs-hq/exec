import type { Locator, Page } from '@playwright/test';
import { expect, test } from '../fixtures/test.js';
import { PlaywrightTauriHost } from '../host/tauri-host.js';

async function waitForSceneSettled(dialog: Locator): Promise<void> {
  await dialog.locator('.onboarding-scene-in').evaluate(async (el) => {
    el.getBoundingClientRect();
    await Promise.all(el.getAnimations({ subtree: true }).map((animation) => animation.finished.catch(() => undefined)));
  });
}

async function advanceToScreenPractice(page: Page): Promise<Locator> {
  await page.goto('/console.html');
  const dialog = page.locator('dialog.onboarding-dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Get started', exact: true }).click();
  const continueButton = dialog.getByRole('button', { name: 'Continue', exact: true });
  await expect(dialog.getByRole('heading', { name: 'Allow access', level: 1, exact: true })).toBeVisible();
  await continueButton.click();
  await expect(dialog.getByRole('heading', { name: 'Set up a coding agent', level: 1, exact: true })).toBeVisible();
  await expect(continueButton).toBeEnabled();
  await continueButton.click();
  await expect(dialog.getByRole('heading', { name: 'Name your bot', level: 1, exact: true })).toBeVisible();
  await dialog.getByLabel('Name', { exact: true }).fill('Atlas');
  await continueButton.click();
  for (const heading of ['Dictate anywhere', 'Talk to Exec', 'Go hands-free']) {
    await expect(dialog.getByRole('heading', { name: heading, level: 1, exact: true })).toBeVisible();
    await continueButton.click();
  }
  await expect(dialog.getByRole('heading', { name: 'Show Exec what you mean', level: 1, exact: true })).toBeVisible();
  await waitForSceneSettled(dialog);
  return dialog;
}

test.describe('Onboarding Step 8 screen practice', () => {
  test('starts on Magic Pencil, persists switching to Select Area, sends JPEG context for both tools, and keeps VoiceCallPill unclipped at 1040x680', async ({
    browser, baseURL, attachContext,
  }) => {
    const host = new PlaywrightTauriHost({ onboardingCompleted: false });
    const context = await browser.newContext({
      baseURL, serviceWorkers: 'block', viewport: { width: 1040, height: 680 },
    });
    try {
      await attachContext(context, host);
      const page = await context.newPage();
      const dialog = await advanceToScreenPractice(page);
      const preview = dialog.locator('aside');
      const keyboard = preview.getByTestId('practice-keyboard');
      const keycap = (code: string) => keyboard.locator(`[data-key="${code}"]`);
      const effort = dialog.getByRole('img', { name: 'GPT-5.2 Codex, High effort', exact: true });
      const bellInsets = () => dialog.getByRole('group', { name: 'Voice Bell', exact: true }).evaluate((bell) => {
        const card = bell.getBoundingClientRect();
        const desktop = bell.closest('aside')!.getBoundingClientRect();
        return { right: Math.round(desktop.right - card.right), bottom: Math.round(desktop.bottom - card.bottom) };
      });
      const controlSpacingDifference = () => dialog.locator('.voice-call-pill').evaluate((pill) => {
        const center = (selector: string) => {
          const { x, width } = pill.querySelector(selector)!.getBoundingClientRect();
          return x + width / 2;
        };
        const centers = [
          '[data-testid="agent-icons"]', '[data-testid="model-effort"]',
          '[aria-label="Mute microphone"]', '[aria-label="End call"]',
        ].map(center);
        const gaps = centers.slice(1).map((next, index) => next - centers[index]!);
        return Math.max(...gaps) - Math.min(...gaps);
      });
      const imageSize = (gesture: string) => {
        const image = host.getInvocations('onboarding_voice_gesture').findLast(({ args }) => args.gesture === gesture)?.args.screen_image;
        expect(image).toMatch(/^\/9j\//);
        return page.evaluate(async (jpeg) => {
          const img = new Image();
          img.src = `data:image/jpeg;base64,${jpeg}`;
          await img.decode();
          return { width: img.naturalWidth, height: img.naturalHeight };
        }, image);
      };

      await expect.poll(bellInsets).toEqual({ right: 9, bottom: 9 });
      await expect(dialog.getByRole('button', { name: 'Ask about this' })).toHaveCount(0);
      await expect(dialog.getByRole('button', { name: 'Try example' })).toHaveCount(0);
      const toolSwitch = dialog.getByRole('radiogroup', { name: 'Screen tools' });
      const report = dialog.getByRole('group', { name: 'Report selection' });
      await expect(toolSwitch).toBeVisible();
      await expect(report).toBeVisible();
      await expect(keyboard).toBeVisible();
      await expect(toolSwitch.getByRole('radio').nth(0)).toHaveAccessibleName('Magic Pencil');
      await expect(toolSwitch.getByRole('radio').nth(1)).toHaveAccessibleName('Select Area');
      await expect(toolSwitch.getByRole('radio', { name: 'Magic Pencil' })).toBeChecked();
      await expect(preview.getByText('Hold left option and draw over a metric.', { exact: true })).toBeVisible();
      expect((await toolSwitch.boundingBox())!.y).toBeLessThan((await report.boundingBox())!.y);

      const pencilBox = (await report.boundingBox())!;
      await page.keyboard.down('AltLeft');
      await expect(keycap('AltLeft')).toHaveAttribute('data-pressed', 'true');
      const callPill = dialog.locator('.voice-call-pill');
      await expect(callPill).toBeVisible();
      await expect(dialog.locator('.voice-call-pill .bot-avatar')).toHaveAttribute('data-preset', 'teal');
      await expect(effort).toBeVisible();
      await expect.poll(controlSpacingDifference, { timeout: 2_000 }).toBeLessThan(1);
      await expect.poll(bellInsets).toEqual({ right: 9, bottom: 9 });
      const [pillBox, previewBox, activeReportBox] = await Promise.all([
        callPill.boundingBox(),
        preview.boundingBox(),
        report.boundingBox(),
      ]);
      expect(pillBox!.x).toBeGreaterThanOrEqual(previewBox!.x);
      expect(pillBox!.y).toBeGreaterThanOrEqual(previewBox!.y);
      expect(pillBox!.x + pillBox!.width).toBeLessThanOrEqual(Math.min(1040, previewBox!.x + previewBox!.width));
      expect(pillBox!.y + pillBox!.height).toBeLessThanOrEqual(Math.min(680, previewBox!.y + previewBox!.height));
      expect(Math.abs(activeReportBox!.y - pencilBox.y)).toBeLessThan(1);
      expect(Math.abs(activeReportBox!.height - pencilBox.height)).toBeLessThan(1);
      await expect(dialog.getByText('Hey, hello', { exact: true })).toBeVisible();

      await page.mouse.move(pencilBox.x + 15, pencilBox.y + 12);
      await page.mouse.down();
      await page.mouse.move(pencilBox.x + 55, pencilBox.y + 30, { steps: 3 });
      await page.mouse.move(pencilBox.x + 90, pencilBox.y + 12, { steps: 3 });
      await expect(preview.getByText(/^Ask [“"]What is this\?[”"] and let go to send\.$/)).toBeVisible();
      await page.mouse.up();
      await page.keyboard.down('MetaLeft');
      await page.keyboard.up('MetaLeft');
      await page.keyboard.up('AltLeft');
      await expect.poll(() => host.getInvocations('onboarding_voice_gesture').some(({ args }) => args.gesture === 'screen_context')).toBe(true);
      expect(await imageSize('screen_context')).toEqual({ width: 800, height: 160 });
      await host.emit('state:changed', { state: 'speaking', mode: 'hands_free', session_id: 'onboarding-voice' });
      await host.emit('voice:caption', { sessionId: 'onboarding-voice', role: 'assistant', delta: 'Magic Pencil question answered.' });
      await host.emit('state:changed', { state: 'handsfree_locked', mode: 'hands_free', session_id: 'onboarding-voice' });
      await expect(dialog.getByText('Magic Pencil question answered', { exact: false })).toBeVisible();
      await page.keyboard.press('Escape');

      await toolSwitch.getByRole('radio', { name: 'Select Area' }).click();
      await expect(toolSwitch.getByRole('radio', { name: 'Select Area' })).toBeChecked();
      await expect(preview.getByText('Hold left option and drag a box around a metric.', { exact: true })).toBeVisible();
      await expect.poll(() => (
        host.getInvocations('voice_settings_set').at(-1)?.args.preferences as { screenTool?: string } | undefined
      )?.screenTool).toBe('area');

      const areaBox = (await report.boundingBox())!;
      await page.keyboard.down('AltLeft');
      try {
        await expect(keycap('AltLeft')).toHaveAttribute('data-pressed', 'true');
        await page.mouse.move(areaBox.x + 8, areaBox.y + 4);
        await page.mouse.down();
        await page.mouse.move(areaBox.x + areaBox.width - 8, areaBox.y + 34, { steps: 5 });
        await expect(preview.getByText(/^Ask [“"]What is this\?[”"] and let go to send\.$/)).toBeVisible();
      } finally {
        await page.keyboard.up('AltLeft');
        await page.mouse.up();
      }
      await expect(keycap('AltLeft')).toHaveAttribute('data-pressed', 'false');
      await expect(dialog.getByText('Layout shift measures', { exact: false })).toBeVisible();
      const crop = await imageSize('ptt_up');
      expect(crop.width).toBeLessThan(800);
      expect(crop.height).toBeLessThan(80);
    } finally {
      await context.close();
      await host.dispose();
    }
  });

  test('hydrates Select Area on Step 8 when voice_settings saved screenTool: area', async ({
    browser, baseURL, attachContext,
  }) => {
    const host = new PlaywrightTauriHost({ onboardingCompleted: false });
    const initial = await host.invoke('console', 'voice_settings_get') as { preferences: Record<string, unknown> };
    await host.invoke('console', 'voice_settings_set', {
      preferences: { ...initial.preferences, screenTool: 'area' },
    });
    host.clearInvocations();

    const context = await browser.newContext({
      baseURL, serviceWorkers: 'block', viewport: { width: 1040, height: 680 },
    });
    try {
      await attachContext(context, host);
      const page = await context.newPage();
      const dialog = await advanceToScreenPractice(page);
      const preview = dialog.locator('aside');
      const toolSwitch = dialog.getByRole('radiogroup', { name: 'Screen tools' });
      await expect(toolSwitch.getByRole('radio', { name: 'Select Area' })).toBeChecked();
      await expect(preview.getByText('Hold left option and drag a box around a metric.', { exact: true })).toBeVisible();
      expect(host.getInvocations('voice_settings_set')).toHaveLength(0);
    } finally {
      await context.close();
      await host.dispose();
    }
  });
});
