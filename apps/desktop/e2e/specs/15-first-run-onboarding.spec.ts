import type { Locator } from '@playwright/test';
import { expect, test } from '../fixtures/test.js';
import { PlaywrightTauriHost } from '../host/tauri-host.js';

const pillFrame = (pill: Locator) => pill.evaluate((node) => {
  const { width, height, borderRadius, rowGap } = getComputedStyle(node);
  return { width, height, borderRadius, rowGap };
});

test.describe('First-run onboarding gate and completion persistence', () => {
  test('default seeded host boots straight into Console with no onboarding dialog open', async ({ page, tauriHost }) => {
    const storageKey = `exec.onboarding.v1:${tauriHost.state.fapi.userId}`;
    await page.goto('/console.html');
    await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible();
    await expect(page.locator('dialog.onboarding-dialog')).toHaveCount(0);
    expect(await page.evaluate((key) => window.localStorage.getItem(key), storageKey)).toBe('done');
    await expect.poll(() => tauriHost.state.voiceKeysPause.paused).toBe(false);
  });

  test('first-run host completes onboarding, creates a bot, saves completion, and stays closed across reload', async ({
    browser, baseURL, attachContext,
  }) => {
    const host = new PlaywrightTauriHost({ onboardingCompleted: false });
    const context = await browser.newContext({ baseURL, serviceWorkers: 'block', viewport: { width: 1440, height: 900 } });
    try {
      await attachContext(context, host);
      const page = await context.newPage();
      const storageKey = `exec.onboarding.v1:${host.state.fapi.userId}`;
      await page.goto('/console.html');

      const dialog = page.locator('dialog.onboarding-dialog');
      const header = dialog.locator('header');
      const preview = dialog.locator('aside');
      const keyboard = preview.getByTestId('practice-keyboard');
      const keycap = (code: string) => keyboard.locator(`[data-key="${code}"]`);
      const progress = dialog.getByRole('progressbar', { name: 'Setup progress' });
      const progressPosition = () => progress.evaluate((track) => {
        const onboarding = track.closest('dialog')!;
        const header = onboarding.querySelector('header')!.getBoundingClientRect();
        const form = onboarding.querySelector('h1')!.closest('form')!;
        const formPane = form.closest('section')!.getBoundingClientRect();
        const formScrollArea = form.parentElement!.getBoundingClientRect();
        const previewPane = onboarding.querySelector('aside')!.getBoundingClientRect();
        const row = track.parentElement!.getBoundingClientRect();
        return {
          leftOffset: row.left - formPane.left, rightOffset: formPane.right - row.right,
          gapBelowHeader: row.top - header.bottom, gapAboveForm: formScrollArea.top - row.bottom,
          bandHeight: formScrollArea.top - header.bottom, previewOffset: previewPane.top - header.bottom,
          trackWidth: track.getBoundingClientRect().width,
        };
      });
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
      const effort = dialog.getByRole('img', { name: 'GPT-5.2 Codex, High effort', exact: true });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole('heading', { name: 'Welcome to Exec, Ada', level: 1, exact: true })).toBeVisible();
      await expect(preview.getByText('Start from scratch', { exact: true })).toBeVisible();
      await expect(progress).toHaveAttribute('aria-valuetext', 'Step 1 of 13');
      const firstStepProgress = await progressPosition();
      expect(firstStepProgress).toMatchObject({ leftOffset: 24, rightOffset: 24, previewOffset: 0 });
      expect(firstStepProgress.gapBelowHeader).toBeGreaterThanOrEqual(8);
      expect(firstStepProgress.gapBelowHeader).toBeLessThanOrEqual(12);
      expect(firstStepProgress.gapAboveForm).toBeGreaterThanOrEqual(0);
      expect(firstStepProgress.bandHeight).toBeLessThanOrEqual(34);
      expect(await page.evaluate((key) => window.localStorage.getItem(key), storageKey)).toBeNull();
      await expect.poll(() => host.state.voiceKeysPause.paused).toBe(true);

      await dialog.getByRole('button', { name: 'Get started', exact: true }).click();

      const continueButton = dialog.getByRole('button', { name: 'Continue', exact: true });
      await expect(dialog.getByRole('heading', { name: 'Allow access', level: 1, exact: true })).toBeVisible();
      await expect(preview.getByText('Release handoff', { exact: true })).toBeVisible();
      await expect(keyboard).toHaveCount(0);
      await expect(progress).toHaveAttribute('aria-valuetext', 'Step 2 of 13');
      expect(await progressPosition()).toEqual(firstStepProgress);
      const back = header.getByRole('button', { name: 'Back', exact: true });
      await expect(back).toHaveText('');
      expect(await back.evaluate((el) => ({ width: el.getBoundingClientRect().width, height: el.getBoundingClientRect().height }))).toEqual({ width: 24, height: 24 });
      await back.press('Enter');
      await expect(progress).toHaveAttribute('aria-valuetext', 'Step 1 of 13');
      await dialog.getByRole('button', { name: 'Get started', exact: true }).click();
      await continueButton.click();

      await expect(dialog.getByRole('heading', { name: 'Set up a coding agent', level: 1, exact: true })).toBeVisible();
      await expect(preview.getByRole('tab', { name: 'Article.tsx', exact: true })).toBeVisible();
      await expect(continueButton).toBeEnabled();
      await continueButton.click();

      await expect(dialog.getByRole('heading', { name: 'Name your bot', level: 1, exact: true })).toBeVisible();
      await expect(preview.getByText('Your bot', { exact: true })).toBeVisible();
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
        lines: el.getClientRects().length, pillHeight: el.parentElement!.offsetHeight,
        padding: el instanceof HTMLElement ? el.parentElement!.offsetWidth - el.offsetWidth : 0,
      }))).toEqual({ lines: 1, pillHeight: 36, padding: expect.any(Number) });
      expect(await dictationPromptText.evaluate((el) => (el instanceof HTMLElement ? el.parentElement!.offsetWidth - el.offsetWidth : 0))).toBeGreaterThanOrEqual(28);
      await page.keyboard.down('ControlLeft');
      await expect(keycap('ControlLeft')).toHaveAttribute('data-pressed', 'true');
      await expect(dialog.locator('.voice-call-pill')).toBeVisible();
      await expect(dialog.locator('svg[viewBox="0 0 44 24"]')).toBeVisible();
      await page.keyboard.up('ControlLeft');
      await expect(keycap('ControlLeft')).toHaveAttribute('data-pressed', 'false');
      await expect(dictationBox).toHaveValue('Hey, hello');
      await continueButton.click();

      await expect(dialog.getByRole('heading', { name: 'Talk to Exec', level: 1, exact: true })).toBeVisible();
      const voicePromptText = dialog.getByTestId('onboarding-idle-pill').locator('span');
      await expect(voicePromptText).toHaveText('Hold left option and speak');
      expect(await voicePromptText.evaluate((el) => ({ lines: el.getClientRects().length, pillHeight: el.parentElement!.offsetHeight }))).toEqual({ lines: 1, pillHeight: 36 });
      expect(await voicePromptText.evaluate((el) => (el instanceof HTMLElement ? el.parentElement!.offsetWidth - el.offsetWidth : 0))).toBeGreaterThanOrEqual(28);
      await expect.poll(bellInsets).toEqual({ right: 9, bottom: 9 });
      await page.keyboard.down('AltLeft');
      await expect(keycap('AltLeft')).toHaveAttribute('data-pressed', 'true');
      await expect(dialog.locator('.voice-call-pill')).toBeVisible();
      await expect(effort).toBeVisible({ timeout: 2_000 });
      await expect(effort.locator('[data-lit]')).toHaveAttribute('data-lit', '3');
      await expect.poll(bellInsets).toEqual({ right: 9, bottom: 9 });
      await expect.poll(controlSpacingDifference, { timeout: 2_000 }).toBeLessThan(1);
      const practicePillFrame = await pillFrame(dialog.locator('.voice-call-pill'));
      await page.keyboard.up('AltLeft');
      await expect(dialog).toContainText('Hey, hello');
      await expect(dialog).toContainText('Hey there, nice to meet you.');
      await continueButton.click();

      await expect(dialog.getByRole('heading', { name: 'Go hands-free', level: 1, exact: true })).toBeVisible();
      const handsFreePromptText = dialog.getByTestId('onboarding-idle-pill').locator('span');
      await expect(handsFreePromptText).toHaveText('Hold left option + left command and speak');
      expect(await handsFreePromptText.evaluate((el) => ({
        lines: el.getClientRects().length, pillHeight: el.parentElement!.offsetHeight, radius: getComputedStyle(el.parentElement!).borderTopLeftRadius,
      }))).toEqual({ lines: 1, pillHeight: 36, radius: '10px' });
      expect(await handsFreePromptText.evaluate((el) => (el instanceof HTMLElement ? el.parentElement!.offsetWidth - el.offsetWidth : 0))).toBeGreaterThanOrEqual(28);
      await page.keyboard.down('AltLeft');
      await page.keyboard.down('MetaLeft');
      await expect(keycap('MetaLeft')).toHaveAttribute('data-pressed', 'true');
      await page.keyboard.up('MetaLeft');
      await page.keyboard.up('AltLeft');
      await expect.poll(() => host.getInvocations('onboarding_voice_gesture').some(({ args }) => args.gesture === 'handsfree_lock')).toBe(true);
      await host.emit('state:changed', { state: 'speaking', mode: 'hands_free', session_id: 'onboarding-voice' });
      await host.emit('voice:caption', { sessionId: 'onboarding-voice', role: 'assistant', delta: 'Hey! Hands-free is working.' });
      await host.emit('state:changed', { state: 'handsfree_locked', mode: 'hands_free', session_id: 'onboarding-voice' });
      await expect(dialog).toContainText('Hey! Hands-free is working.');
      await expect(effort).toBeVisible();
      await expect.poll(controlSpacingDifference, { timeout: 2_000 }).toBeLessThan(1);
      await page.keyboard.press('Escape');
      await continueButton.click();

      for (const heading of ['Show Exec what you mean', 'Build in a project', 'Design on a canvas', 'Edit video', 'Plan on a board']) {
        await expect(dialog.getByRole('heading', { name: heading, level: 1, exact: true })).toBeVisible();
        await continueButton.click();
      }
      await expect(dialog.getByRole('heading', { name: 'You are all set', level: 1, exact: true })).toBeVisible();
      await expect(progress).toHaveAttribute('aria-valuetext', 'Step 13 of 13');
      expect(await progressPosition()).toEqual(firstStepProgress);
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
      expect(await pillFrame(voicePill)).toEqual(practicePillFrame);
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
    } finally { await context.close(); await host.dispose(); }
  });
});
