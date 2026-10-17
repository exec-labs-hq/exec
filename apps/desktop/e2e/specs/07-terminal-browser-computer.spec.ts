import { expect, test } from '../fixtures/test.js';
import { newWorkspaceTab, openSeededThread } from './helpers/workspace-open.js';

const base64 = (text: string): string => Buffer.from(text, 'utf8').toString('base64');

test.describe('Integrated Terminal, Built-In Browser Surface & Computer Use Mirror', () => {
  test('streams PTY output into the terminal DOM and shows the session ended after pty-exit', async ({ page, tauriHost }) => {
    await openSeededThread(page);
    await newWorkspaceTab(page, 'New terminal');

    await expect.poll(() => tauriHost.getInvocations('pty_create').length).toBe(1);
    const created = tauriHost.getInvocations('pty_create')[0]!.args as { id: string; thread_id: string; cols: number; rows: number };
    expect(created.thread_id).toBe('wt-main');
    expect(created.cols).toBeGreaterThan(0);
    const terminal = page.locator('.xterm');
    await expect(terminal).toBeVisible();

    await tauriHost.emit(`pty-data-${created.id}`, base64('cargo build --release\r\nbuild succeeded\r\n'));
    await expect(terminal).toContainText('build succeeded');

    await tauriHost.emit(`pty-exit-${created.id}`, { id: created.id, reason: 'exited' });
    await expect(terminal).toContainText('build succeeded');
  });

  test('shows the ended notice with Restart and Close when an agent terminal exits', async ({ page, tauriHost }) => {
    await openSeededThread(page);
    await page.getByRole('button', { name: 'New workspace tab' }).first().click();
    await page.getByRole('menuitem', { name: 'Agents' }).hover();
    await page.getByRole('menu', { name: 'Agents' }).getByRole('menuitem', { name: 'Codex CLI' }).click();

    await expect.poll(() => tauriHost.getInvocations('pty_create_agent').length).toBe(1);
    const { id } = tauriHost.getInvocations('pty_create_agent')[0]!.args as { id: string };
    await tauriHost.emit(`pty-data-${id}`, base64('agent ready\r\n'));
    await expect(page.locator('.xterm')).toContainText('agent ready');
    await expect(page.getByText('Codex CLI finished.')).toHaveCount(0);

    await tauriHost.emit(`pty-exit-${id}`, { id, reason: 'exited' });
    const notice = page.getByRole('status').filter({ hasText: 'Codex CLI finished.' });
    await expect(notice).toBeVisible();
    await expect(notice.getByRole('button', { name: 'Close' })).toBeVisible();

    await notice.getByRole('button', { name: 'Restart' }).click();
    await expect.poll(() => tauriHost.getInvocations('pty_create_agent').length).toBe(2);
    await expect(page.getByText('Codex CLI finished.')).toHaveCount(0);
  });

  test('creates the browser page at its hole, freezes it under a menu, and handles detach and return', async ({ page, tauriHost }) => {
    await openSeededThread(page);
    await newWorkspaceTab(page, 'New browser');

    const address = page.getByRole('textbox', { name: 'Address' });
    await address.fill('https://docs.exec.test/architecture');
    await address.press('Enter');
    await expect.poll(() => tauriHost.getInvocations('browser_create').length).toBe(1);
    const created = tauriHost.getInvocations('browser_create')[0]!.args as {
      label: string; url: string; rect: { width: number; height: number };
    };
    expect(created.url).toBe('https://docs.exec.test/architecture');
    expect(created.rect.width).toBeGreaterThan(0);
    expect(created.rect.height).toBeGreaterThan(0);

    const freezes = () => tauriHost.getInvocations('browser_set_frozen').map((call) => call.args);
    expect(freezes()).toEqual([]);
    await page.getByRole('button', { name: 'Browser options menu' }).click();
    const menu = page.getByRole('menu', { name: 'Browser options' });
    await expect(menu).toBeVisible();
    await expect.poll(() => tauriHost.getInvocations('browser_snapshot').length).toBeGreaterThan(0);
    await expect.poll(freezes).toEqual([{ label: created.label, frozen: true }]);

    await menu.getByRole('menuitem', { name: 'Viewport Size' }).click();
    await menu.getByRole('button', { name: /Mobile/i }).click();
    await expect(menu).toBeHidden();
    await expect.poll(freezes).toEqual([{ label: created.label, frozen: true }, { label: created.label, frozen: false }]);

    await tauriHost.emit('browser://detached', { label: created.label });
    await expect(page.getByText('Open in a separate window')).toBeVisible();
    await expect(address).toHaveCount(0);
    await page.getByRole('button', { name: 'Bring back here' }).click();
    await expect.poll(() => tauriHost.getInvocations('browser_reattach').map((call) => call.args)).toEqual([{ label: created.label }]);

    await expect(page.getByText('Open in a separate window')).toHaveCount(0);
    await expect(address).toBeVisible();
  });

  test('opens the Computer Use mirror and transitions Take over and Return to sandbox', async ({ page, tauriHost, baseURL }) => {
    await openSeededThread(page);

    await tauriHost.emit('computer://open-request', {
      targetApp: 'Calculator', agentName: 'Codex', streamUrl: `${baseURL}/material-icons/console.svg`,
    });
    await expect(page.getByRole('img', { name: 'Computer Screen Mirror' })).toBeVisible();
    await tauriHost.emit('computer://action', {
      type: 'move', x: 180, y: 220, targetApp: 'Calculator', agentName: 'Codex', timestamp: Date.now(),
    });

    await page.getByRole('button', { name: 'Take over' }).click({ force: true });
    await expect.poll(() => tauriHost.getInvocations('computer_take_over').length).toBe(1);
    await expect(page.getByText('You have control')).toBeVisible();
    await expect(page.getByText('Calculator is on your screen')).toBeVisible();

    await page.getByRole('button', { name: 'Return to sandbox' }).click();
    await expect.poll(() => tauriHost.getInvocations('computer_return_to_sandbox').length).toBe(1);
    await expect(page.getByText('You have control')).toBeHidden();
  });
});
