import { expect, test } from '../fixtures/test.js';
import { PlaywrightTauriHost } from '../host/tauri-host.js';

test.describe('First-run onboarding gate and completion persistence', () => {
  test('default seeded host boots straight into Console with no onboarding dialog open', async ({
    page,
    tauriHost,
  }) => {
    const storageKey = `exec.onboarding.v1:${tauriHost.state.fapi.userId}`;
    await page.goto('/console.html');

    await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible();
    await expect(page.locator('dialog.onboarding-dialog')).toHaveCount(0);
    expect(await page.evaluate((key) => window.localStorage.getItem(key), storageKey)).toBe('done');
    await expect.poll(() => tauriHost.state.voiceKeysPause.paused).toBe(false);
  });

  test('first-run host completes onboarding, creates a bot, saves completion, and stays closed across reload', async ({
    browser,
    baseURL,
    attachContext,
  }) => {
    const host = new PlaywrightTauriHost({ onboardingCompleted: false });
    const context = await browser.newContext({
      baseURL,
      serviceWorkers: 'block',
      viewport: { width: 1440, height: 900 },
    });
    try {
      await attachContext(context, host);
      const page = await context.newPage();
      const storageKey = `exec.onboarding.v1:${host.state.fapi.userId}`;
      await page.goto('/console.html');

      const dialog = page.locator('dialog.onboarding-dialog');
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole('heading', { name: 'Welcome to Exec, Ada', level: 1, exact: true })).toBeVisible();
      expect(await page.evaluate((key) => window.localStorage.getItem(key), storageKey)).toBeNull();
      await expect.poll(() => host.state.voiceKeysPause.paused).toBe(true);

      await dialog.getByRole('button', { name: 'Get started', exact: true }).click();

      const continueButton = dialog.getByRole('button', { name: 'Continue', exact: true });
      await expect(dialog.getByRole('heading', { name: 'Allow access', level: 1, exact: true })).toBeVisible();
      await continueButton.click();

      await expect(dialog.getByRole('heading', { name: 'Set up a coding agent', level: 1, exact: true })).toBeVisible();
      await expect(continueButton).toBeEnabled();
      await continueButton.click();

      await expect(dialog.getByRole('heading', { name: 'Name your bot', level: 1, exact: true })).toBeVisible();
      await expect(continueButton).toBeDisabled();
      const nameInput = dialog.getByLabel('Name', { exact: true });
      await expect(nameInput).toBeEnabled();
      await nameInput.fill('Atlas');
      await expect(continueButton).toBeEnabled();
      await continueButton.click();

      await expect(dialog.getByRole('heading', { name: 'Dictate anywhere', level: 1, exact: true })).toBeVisible();
      const dictationForm = dialog.getByRole('form', { name: 'Dictation input' });
      await expect(dictationForm.locator('button')).toHaveCount(0);
      const dictationBox = dictationForm.locator('textarea');
      await expect(dictationBox).toBeEditable();
      const dictationPromptText = dialog.getByTestId('onboarding-idle-pill').locator('span');
      await expect(dictationPromptText).toHaveText('Hold left control and speak');
      expect(await dictationPromptText.evaluate((el) => ({
        lines: el.getClientRects().length,
        pillHeight: el.parentElement!.offsetHeight,
        padding: el instanceof HTMLElement ? el.parentElement!.offsetWidth - el.offsetWidth : 0,
      }))).toEqual({ lines: 1, pillHeight: 36, padding: expect.any(Number) });
      expect(await dictationPromptText.evaluate((el) => (el instanceof HTMLElement ? el.parentElement!.offsetWidth - el.offsetWidth : 0))).toBeGreaterThanOrEqual(28);
      await page.keyboard.down('ControlLeft');
      await expect(dialog.locator('.voice-call-pill')).toBeVisible();
      await expect(dialog.locator('svg[viewBox="0 0 44 24"]')).toBeVisible();
      await page.keyboard.up('ControlLeft');
      await expect(dictationBox).toHaveValue('Hey, hello');
      await continueButton.click();

      await expect(dialog.getByRole('heading', { name: 'Talk to Exec', level: 1, exact: true })).toBeVisible();
      const voicePromptText = dialog.getByTestId('onboarding-idle-pill').locator('span');
      await expect(voicePromptText).toHaveText('Hold left option and speak');
      expect(await voicePromptText.evaluate((el) => ({
        lines: el.getClientRects().length,
        pillHeight: el.parentElement!.offsetHeight,
      }))).toEqual({ lines: 1, pillHeight: 36 });
      expect(await voicePromptText.evaluate((el) => (el instanceof HTMLElement ? el.parentElement!.offsetWidth - el.offsetWidth : 0))).toBeGreaterThanOrEqual(28);
      await page.keyboard.down('AltLeft');
      await expect(dialog.locator('.voice-call-pill')).toBeVisible();
      await page.keyboard.up('AltLeft');
      await expect(dialog).toContainText('Hey, hello');
      await expect(dialog).toContainText('Hey there, nice to meet you.');
      await continueButton.click();

      await expect(dialog.getByRole('heading', { name: 'Go hands-free', level: 1, exact: true })).toBeVisible();
      const handsFreePromptText = dialog.getByTestId('onboarding-idle-pill').locator('span');
      await expect(handsFreePromptText).toHaveText('Hold left option + left command and speak');
      expect(await handsFreePromptText.evaluate((el) => ({
        lines: el.getClientRects().length,
        pillHeight: el.parentElement!.offsetHeight,
        radius: getComputedStyle(el.parentElement!).borderTopLeftRadius,
      }))).toEqual({ lines: 1, pillHeight: 36, radius: '10px' });
      expect(await handsFreePromptText.evaluate((el) => (el instanceof HTMLElement ? el.parentElement!.offsetWidth - el.offsetWidth : 0))).toBeGreaterThanOrEqual(28);
      await page.keyboard.down('AltLeft');
      await page.keyboard.down('MetaLeft');
      await page.keyboard.up('MetaLeft');
      await page.keyboard.up('AltLeft');
      await expect(dialog).toContainText('Hey! Hands-free is working.');
      await page.keyboard.press('Escape');
      await continueButton.click();

      for (const heading of [
        'Build in a project',
        'Design on a canvas',
        'Edit video',
        'Plan on a board',
      ]) {
        await expect(dialog.getByRole('heading', { name: heading, level: 1, exact: true })).toBeVisible();
        await continueButton.click();
      }

      await expect(dialog.getByRole('heading', { name: 'You are all set', level: 1, exact: true })).toBeVisible();
      const card = dialog.locator('aside [data-face]');
      const cardBox = await card.boundingBox();
      expect(cardBox).not.toBeNull();
      await page.mouse.move(cardBox!.x + cardBox!.width / 2, cardBox!.y + cardBox!.height / 2);
      await page.mouse.down();
      await page.mouse.move(cardBox!.x + cardBox!.width / 2 + 80, cardBox!.y + cardBox!.height / 2 + 24);
      const draggedTransform = await card.evaluate((el) => (el as HTMLElement).style.transform);
      expect(draggedTransform).toContain('translate3d(');
      expect(draggedTransform).not.toContain('translate3d(0px, 0px, 0)');
      await page.mouse.up();

      const bindCountBeforeFinish = host.getInvocations('bind_voice_conversation').length;
      await dialog.getByRole('button', { name: 'Start using Exec', exact: true }).click();

      await expect(dialog).toHaveCount(0);
      expect(host.getInvocations('harness_personal_bot_create')).toHaveLength(1);
      expect(host.state.tasks[0]?.title).toBe('Atlas');
      await expect(page.getByRole('button', { name: 'Atlas', exact: true }).first()).toBeVisible();
      expect(await page.evaluate((key) => window.localStorage.getItem(key), storageKey)).toBe('done');
      await expect.poll(() => host.state.voiceKeysPause.paused).toBe(false);
      await expect.poll(() => host.getInvocations('bind_voice_conversation').length).toBeGreaterThan(bindCountBeforeFinish);
      expect(host.getInvocations('bind_voice_conversation').at(-1)?.args).toEqual({});
      await page.getByRole('textbox', { name: 'Task for coding agent' }).click();
      await expect(page.getByRole('button', { name: 'Start voice' })).toBeVisible();

      // Unfocused desktop corner overlay opens VoiceCallPill on click, docks on Console focus, and pops back on blur.
      await host.emit('dock:changed', { docked: false });
      const companion = await context.newPage();
      await companion.setViewportSize({ width: 250, height: 120 });
      await companion.goto('/companion/?browser_label=companion');
      const launcher = companion.getByRole('button', { name: 'Start voice', exact: true });
      await expect(launcher).toBeVisible();
      await launcher.click();
      const voicePill = companion.getByRole('group', { name: /^Voice call\./ });
      await expect(voicePill).toBeVisible();
      await expect(voicePill).toContainText('Listening');
      await expect(voicePill).toContainText('Atlas');
      await host.emit('dock:changed', { docked: true });
      await expect(page.locator('#sidebar-voice-dock')).toContainText('Listening');
      await expect(voicePill).toBeHidden();
      await host.emit('dock:changed', { docked: false });
      await expect(voicePill).toBeVisible();
      await voicePill.getByRole('button', { name: 'End call' }).click();
      await expect(voicePill).toBeHidden();
      await expect(launcher).toBeVisible();
      await companion.close();
      await host.emit('dock:changed', { docked: true });
      await page.reload();
      await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible();
      await expect(dialog).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Atlas', exact: true }).first()).toBeVisible();
      expect(await page.evaluate((key) => window.localStorage.getItem(key), storageKey)).toBe('done');
      await expect.poll(() => host.state.voiceKeysPause.paused).toBe(false);
    } finally {
      await context.close();
      await host.dispose();
    }
  });
});
