import { expect, test } from '../fixtures/test.js';
import { openRecoveryChat } from './recovery-helpers.js';
import { toasts } from '../fixtures/toasts.js';

const FORBIDDEN_JARGON = /\b(sidecar|local service|handshake|transport|rejected|bridge)\b/i;

test.describe('Phase 4: Reliability, Fault Recovery, Storage Health, Quit Confirmation & Listener Bounds', () => {
  test('drains the owned host before its browser page closes', async ({ page, tauriHost }) => {
    const dispose = tauriHost.dispose.bind(tauriHost);
    tauriHost.dispose = async () => {
      const pageWasClosed = page.isClosed();
      try {
        expect(pageWasClosed, 'The host must drain while its browser page is still alive').toBe(false);
      } finally { await dispose(); }
    };
    await page.goto('/console.html');
    await expect(page.getByRole('button', { name: 'Collapse sidebar', exact: true })).toBeVisible();
  });

  test('renders CoreRecoveryOverlay on core service fault, invokes restart_exec, and recovers on healthy event', async ({
    page,
    tauriHost,
  }) => {
    await page.goto('/console.html');
    await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible();

    await tauriHost.emit('service:health', {
      service: 'core',
      state: 'unavailable',
      message: "Couldn't complete that action. Try again.",
      retryable: true,
    });

    await expect(toasts(page).getByText('Exec needs to restart.')).toBeVisible();
    const bodyText = await page.locator('body').innerText();
    expect(bodyText).not.toMatch(FORBIDDEN_JARGON);
    expect(bodyText).not.toContain('\u2014');

    await page.getByRole('button', { name: 'Restart Exec' }).click();
    await expect.poll(() => tauriHost.getInvocations('restart_exec').length).toBe(1);

    await tauriHost.emit('service:health', {
      service: 'core',
      state: 'recovering',
      message: 'Exec is reconnecting.',
      retryable: false,
    });
    await expect(toasts(page).getByText('Exec is reconnecting.')).toBeVisible();

    await tauriHost.emit('service:health', {
      service: 'core',
      state: 'healthy',
      message: 'Exec is ready.',
      retryable: false,
    });
    await expect(toasts(page).getByText('Exec is reconnecting.')).toBeHidden();
  });

  test('renders SystemStatusBanners for stalled storage and unavailable audio without blocking workspace', async ({
    page,
    tauriHost,
  }) => {
    await openRecoveryChat(page);
    const composer = page.getByRole('textbox', { name: 'Task for coding agent' });
    await composer.fill('Keep this draft while saving is stalled.');

    await tauriHost.emit('harness:storage-health', { state: 'stalled' });
    await expect(toasts(page).getByText('Saving is taking longer than usual.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Send task', exact: true })).toBeDisabled();
    await expect(composer).toHaveValue('Keep this draft while saving is stalled.');

    await tauriHost.emit('service:health', {
      service: 'audio',
      state: 'unavailable',
      message: 'Voice is unavailable.',
      retryable: true,
    });
    await expect(page.getByText('Voice is unavailable.', { exact: true })).toBeVisible();

    await tauriHost.emit('harness:storage-health', { state: 'healthy' });
    await expect(page.getByText('Saving is taking longer than usual.')).toBeHidden();
    await expect(page.getByRole('button', { name: 'Send task', exact: true })).toBeEnabled();
  });

  test('times out an actual finite IPC after 45 seconds of browser time and ignores its late completion', async ({ page, tauriHost }) => {
    await page.goto('/console.html');
    await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible();
    await page.getByRole('button', { name: /^Memory/i }).click();
    const note = page.getByText('Bounded IPC Watchdog Rule', { exact: true }).first();
    await expect(note).toBeVisible();
    await page.clock.install();
    const held = tauriHost.holdCommand('memory_get');
    await note.click();
    await held.waitForCall;
    tauriHost.state.memory.notes[0]!.body = 'Late completion must never replace the timeout screen.';
    const start = performance.now();
    await page.clock.fastForward(46_000);
    await expect(page.getByText('Exec needs to restart.', { exact: true })).toBeVisible();
    expect(performance.now() - start).toBeLessThan(1_000);
    expect(tauriHost.getInvocations('plugin:event|emit').some((call) => (
      call.args.event === 'service:health'
      && (call.args.payload as { state?: string })?.state === 'unavailable'
    ))).toBe(true);
    held.release();
    await expect(held.waitForSettlement).resolves.toMatchObject({
      ok: true, value: { memory: { body: 'Late completion must never replace the timeout screen.' } },
    });
    await tauriHost.emit('service:health', { service: 'core', state: 'healthy', message: 'Exec is ready.', retryable: false });
    await expect(page.getByText('Exec needs to restart.', { exact: true })).toBeHidden();
    await expect(page.getByText('Memory is unavailable right now.', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Go back', exact: true })).toBeVisible();
    await expect(page.getByText('Late completion must never replace the timeout screen.', { exact: true })).toBeHidden();
    expect(tauriHost.getInvocations('memory_get')).toHaveLength(1);
  });

  test('handles window:close-requested quit confirmation cancel and confirm flows and bounds event listeners across route churn', async ({
    page,
    tauriHost,
  }) => {
    await page.goto('/console.html');
    await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible();

    await tauriHost.emit('window:close-requested', {});
    await expect(page.getByRole('heading', { name: 'Quit Exec?' })).toBeVisible();
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect.poll(() => tauriHost.getInvocations('cancel_console_close').length).toBe(1);

    await tauriHost.emit('window:close-requested', {});
    await expect(page.getByRole('heading', { name: 'Quit Exec?' })).toBeVisible();
    await page.getByRole('button', { name: 'Quit Exec', exact: true }).click();
    await expect.poll(() => tauriHost.getInvocations('quit_exec').length).toBe(1);

    // Measure committed route transitions, with instrumentation required to exist.
    const listenerCount = () => page.evaluate(() => (
      window as unknown as { __exec_e2e_listener_count: () => number }
    ).__exec_e2e_listener_count());
    const baselineListeners = await listenerCount();
    expect(baselineListeners).toBeGreaterThan(0);
    for (let i = 0; i < 4; i += 1) {
      await page.getByRole('button', { name: /^Loops/i }).click();
      await expect(page.getByRole('heading', { name: 'Loops', exact: true })).toBeVisible();
      await page.getByRole('button', { name: /^Plans/i }).click();
      await expect(page.getByRole('heading', { name: 'Plans', exact: true })).toBeVisible();
      await page.getByRole('button', { name: /^Memory/i }).click();
      await expect(page.getByRole('heading', { name: 'Memory', exact: true })).toBeVisible();
    }
    const finalListeners = await listenerCount();
    expect(finalListeners - baselineListeners).toBeLessThanOrEqual(5);
  });

  test('recovers from Workspace unavailable automatically when core service:health transitions to healthy', async ({
    page,
    tauriHost,
  }) => {
    tauriHost.failNext('organization_bootstrap', {
      code: 'engine_unavailable',
      message: "Exec's local engine isn't responding. Your history is saved on this Mac.",
      retryable: true,
    });

    await page.goto('/console.html');
    await expect(toasts(page).getByText('Workspace unavailable', { exact: true })).toBeVisible();

    await tauriHost.emit('service:health', {
      service: 'core',
      state: 'healthy',
      message: 'Exec is ready.',
      retryable: false,
    });

    await expect(page.getByRole('heading', { name: 'Workspace unavailable', exact: true })).toBeHidden();
    await expect(page.getByRole('button', { name: 'Collapse sidebar', exact: true })).toBeVisible();
  });
});
