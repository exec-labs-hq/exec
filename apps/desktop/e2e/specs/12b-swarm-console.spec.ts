import { expect, test } from '../fixtures/test.js';
import { openSeededWorkspace } from './support/open-workspace.js';
import { openRecoverySettings } from './recovery-helpers.js';
import { seedManagedTree, type TreeWorker } from './support/orchestration-tree.js';

/** The strip's summary button, named by how many agents it leads, such as `4 agents`. */
const AGENTS_TRIGGER = /^\d+ agents?/u;

/** Four on-the-fly writers racing under one lead, as an RSI Swarm does. */
function seedSwarm(host: Parameters<typeof seedManagedTree>[0]): void {
  const { root, child } = seedManagedTree(host);
  Object.assign(root, { path: '/root', headline: null });
  const racers = ['a', 'b', 'c', 'd'].map((name, index): TreeWorker => ({
    ...structuredClone(child), id: `worker-${index + 1}`, conversationId: `conv-worker-${index + 1}`,
    title: `Optimize ${name}`,
    ...{ path: `/root/opt_${name}`, isolation: 'worktree', roleSource: 'adhoc', mutationCapability: 'mutating' },
  }));
  (host.state.orchestration.threadRun.workers as TreeWorker[]).splice(1, Infinity, ...racers);
}

type SeededMessages = { messages: Array<Record<string, unknown>> };

function ask(host: Parameters<typeof seedManagedTree>[0], runSeq: number, text: string, promptKind: string | null): void {
  const { threadRun } = host.state.orchestration;
  (host.state.orchestration as unknown as SeededMessages).messages.push({
    messageId: `ask-${runSeq}`, runId: threadRun.runId, runSeq, fromKind: 'agent', fromWorkerId: 'worker-1',
    fromPath: '/root/opt_a', toWorkerId: 'worker-root', toPath: '/root', relation: 'child', kind: 'question',
    authority: 'advisory', reMessageId: null, interrupt: false, text, resolvedAtMs: null,
    createdAtMs: host.state.nowMs, deliveredAtMs: null, promptKind,
  });
}

/** An on-the-fly writer racing in its own temporary worktree. */
function seedRacer(host: Parameters<typeof seedManagedTree>[0]): void {
  const { root, child } = seedManagedTree(host);
  Object.assign(root, { path: '/root', headline: null });
  Object.assign(child, {
    path: '/root/verify-auth', isolation: 'worktree', roleSource: 'adhoc', mutationCapability: 'mutating',
  });
}

test.describe('Swarm Console: agents, questions, roles, and the sidebar icon', () => {
  test('saves an on-the-fly worker as a role once', async ({ page, tauriHost }) => {
    seedRacer(tauriHost);
    await page.goto('/console.html');
    await openSeededWorkspace(page, 'Playwright Integration');

    const bar = page.getByRole('region', { name: 'Orchestration context' });
    await expect(bar).toContainText('1 working');
    await bar.getByRole('button', { name: AGENTS_TRIGGER }).click();

    const panel = page.getByRole('dialog', { name: 'Agents' });
    const row = panel.getByRole('treeitem', { name: /Verify auth module/ });

    await row.hover();
    await row.getByRole('button', { name: 'Save as role...' }).click();
    await page.getByRole('dialog', { name: 'Save as role' }).getByRole('button', { name: 'Save role' }).click();
    await expect.poll(() => tauriHost.getInvocations('orchestration_save_adhoc_as_role').length).toBe(1);
    expect(tauriHost.getInvocations('orchestration_save_adhoc_as_role')[0]!.args).toEqual({ worker_id: 'worker-1' });
    await expect(row).toContainText('Saved');
    await expect(row.getByRole('button', { name: 'Save as role...' })).toHaveCount(0);
  });

  test('the sidebar icon reports the real working session and the parallel pill counts it', async ({ page, tauriHost }) => {
    seedRacer(tauriHost);
    await page.goto('/console.html');
    await openSeededWorkspace(page, 'Playwright Integration');

    await expect(page.getByRole('status', { name: /^Working\. 1 working/ })).toBeVisible();
    await expect(page.getByRole('button', { name: '1 agent working. Show agents.' })).toBeVisible();
    await page.getByRole('button', { name: /1 active session/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Sessions' });
    await expect(dialog).toContainText('Verify auth module');
    await expect(dialog).toContainText('Working');
  });

  test('Orchestration settings show only the two delegation switches and the RSI switch saves', async ({ page, tauriHost }) => {
    await page.goto('/console.html');
    const settings = await openRecoverySettings(page, 'Orchestration');
    await expect(settings.getByText('Let a chat delegate work', { exact: true })).toBeVisible();
    await expect(settings.getByText('Let workers race in isolated worktrees (RSI Swarm)', { exact: true })).toBeVisible();
    await expect(settings.getByRole('radiogroup', { name: /Delegation enabled|RSI Swarm enabled/ })).toHaveCount(2);
    for (const gone of ['Sibling', 'Delivery', 'adhoc', 'Ad hoc']) {
      await expect(settings.getByText(gone, { exact: false })).toHaveCount(0);
    }

    const swarm = settings.getByRole('radiogroup', { name: 'RSI Swarm enabled' });
    const wasOn = await swarm.getByRole('radio', { name: 'On', exact: true }).isChecked();
    await swarm.getByRole('radio', { name: wasOn ? 'Off' : 'On', exact: true }).click();
    await expect.poll(() => tauriHost.getInvocations('orchestration_update_settings').length).toBe(1);
    expect(tauriHost.getInvocations('orchestration_update_settings')[0]!.args).toMatchObject({
      settings: { rsiSwarmEnabled: !wasOn },
    });
  });

  test('a four racer swarm is one sidebar row, four [wt] sessions, and one parallel pill', async ({ page, tauriHost }) => {
    seedSwarm(tauriHost);
    await page.goto('/console.html');
    await openSeededWorkspace(page, 'Playwright Integration');

    await expect(page.getByText('.rsi')).toHaveCount(0);
    await expect(page.getByRole('status', { name: /^Working\. 4 working/ })).toHaveCount(1);
    await expect(page.getByRole('button', { name: '4 agents in parallel. Show agents.' })).toBeVisible();
    await page.getByRole('button', { name: /4 active sessions/ }).click();
    const sessions = page.getByRole('dialog', { name: 'Sessions' });
    for (const label of ['Optimize a', 'Optimize b', 'Optimize c', 'Optimize d']) {
      await expect(sessions).toContainText(label);
    }
  });

  test('a person answers a question under the agent that asked it, approves a terminal prompt, and both go away', async ({ page, tauriHost }) => {
    seedSwarm(tauriHost);
    ask(tauriHost, 1, 'Which benchmark counts?', null);
    ask(tauriHost, 2, 'Run the migration script?', 'permission');
    await page.goto('/console.html');
    await openSeededWorkspace(page, 'Playwright Integration');
    await page.getByRole('region', { name: 'Orchestration context' }).getByRole('button', { name: AGENTS_TRIGGER }).click();
    const panel = page.getByRole('dialog', { name: 'Agents' });
    await expect(panel.getByRole('treeitem')).toHaveCount(4);
    await expect(panel.getByRole('tab')).toHaveCount(0);
    await expect(panel.getByText('Which benchmark counts?')).toBeVisible();

    await panel.getByRole('button', { name: 'Answer', exact: true }).click();
    await panel.getByLabel('Your answer').fill('p99 latency');
    await panel.getByRole('button', { name: 'Send', exact: true }).first().click();
    await expect.poll(() => tauriHost.getInvocations('orchestration_send').length).toBe(1);
    expect(tauriHost.getInvocations('orchestration_send')[0]!.args).toMatchObject({
      to: '/root/opt_a', kind: 'answer', text: 'p99 latency', re_message_id: 'ask-1',
    });

    await panel.getByRole('button', { name: 'Approve', exact: true }).click();
    await expect.poll(() => tauriHost.getInvocations('orchestration_send').length).toBe(2);
    expect(tauriHost.getInvocations('orchestration_send')[1]!.args).toMatchObject({ kind: 'answer', text: 'y', re_message_id: 'ask-2' });
    await expect(panel.getByText('Which benchmark counts?')).toHaveCount(0);
    await expect(panel.getByText('Run the migration script?')).toHaveCount(0);
  });

  test('Stop all work stops every racer and clears the parallel pill', async ({ page, tauriHost }) => {
    seedSwarm(tauriHost);
    await page.goto('/console.html');
    await openSeededWorkspace(page, 'Playwright Integration');
    const bar = page.getByRole('region', { name: 'Orchestration context' });
    await bar.getByRole('button', { name: 'Stop all work' }).click();
    const dialog = page.getByRole('dialog', { name: 'Stop this coordinated work?' });
    await expect(dialog.getByText('This will stop the root orchestrator and 4 active workers.')).toBeVisible();
    await dialog.getByRole('button', { name: 'Stop all work' }).click();
    await expect.poll(() => tauriHost.getInvocations('orchestration_stop_scope').length).toBe(1);
    expect(tauriHost.state.orchestration.threadRun.workers.map((w) => w.liveness)).toEqual(Array(5).fill('stopped'));
    await expect(page.getByRole('button', { name: /Show agents\./ })).toHaveCount(0);
  });
});
