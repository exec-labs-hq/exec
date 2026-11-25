import { expect, test } from '../fixtures/test.js';
import type { PlaywrightTauriHost } from '../host/tauri-host.js';
import type { LoopRunSnapshot } from '../../ui/features/loops/model/run-page.js';
import { toasts } from '../fixtures/toasts.js';
test.describe('Autonomous Loops Index, Creation, Detail, Needs-Human Answer Resume & Lifecycle', () => {
  test('renders Loops index table, filters by search query, and opens LoopDetailPage', async ({
    page,
    tauriHost,
  }) => {
    await page.goto('/console.html');

    await page.getByRole('button', { name: /^Loops/i }).click();
    await expect(page.getByRole('heading', { name: 'Loops' })).toBeVisible();
    await expect.poll(() => tauriHost.getInvocations('loop_list').length).toBeGreaterThan(0);

    const auditRow = page.getByRole('button', { name: /^Nightly Audit/i }).first();
    await expect(auditRow).toBeVisible();
    await auditRow.click();

    await expect(page.getByRole('heading', { name: 'Nightly Audit' })).toBeVisible();
    await expect(page.getByText('Audit test stability across workspaces.')).toBeVisible();
    await expect.poll(() => tauriHost.getInvocations('loop_get').length).toBeGreaterThan(0);

    const backBtn = page.getByRole('button', { name: 'Loops', exact: true });
    const box = await backBtn.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.width).toBeLessThan(120);
    await backBtn.click();
    await expect(page.getByRole('heading', { name: 'Loops', exact: true })).toBeVisible();
  });

  test('opens needs_human Run from LoopDetailPage, submits answer in LoopRunAnswerBox, and resumes run', async ({
    page,
    tauriHost,
  }) => {
    await page.goto('/console.html');
    await page.getByRole('button', { name: /^Loops/i }).click();
    await page.getByRole('button', { name: /^Nightly Audit/i }).first().click();

    const viewRunBtn = page.getByRole('button', { name: 'View Run' });
    await expect(viewRunBtn).toBeVisible();
    await viewRunBtn.click();

    await expect.poll(() => tauriHost.getInvocations('loop_run_get').length).toBeGreaterThan(0);
    await expect(page.getByRole('heading', { name: 'Run 1', exact: true })).toBeVisible();
    await expect(page.getByText('Waiting for your answer')).toBeVisible();
    await expect(page.getByText('Checked 12 modules.')).toBeVisible();
    const answerInput = page.getByLabel('Your answer (required)');
    await expect(answerInput).toBeVisible();
    await answerInput.fill('Keep backward-compatible columns for one release cycle.');

    const resumeBtn = page.getByRole('button', { name: 'Resume Run' });
    await expect(resumeBtn).toBeEnabled();
    await resumeBtn.click();

    await expect.poll(() => tauriHost.getInvocations('loop_run_start').length).toBe(1);
    expect(tauriHost.getInvocations('loop_run_start')[0]?.args).toMatchObject({
      loop_id: 'loop-1',
      resume_pursuit_id: 'pursuit-1',
      message: 'Keep backward-compatible columns for one release cycle.',
    });
    const source = await tauriHost.invoke('console', 'loop_run_get', { loop_id: 'loop-1', run_id: 'run-1' }) as LoopRunSnapshot;
    const newRunId = source.run.resumedBy!;
    expect(newRunId).toBeTruthy();
    expect(newRunId).not.toBe('run-1');
    expect(source.pause?.title).toBe('Waiting for your answer');
    await expect.poll(async () => (await tauriHost.invoke('console', 'loop_run_get', { loop_id: 'loop-1', run_id: newRunId }) as LoopRunSnapshot).run.phase).toBe('running');
    const resumed = await tauriHost.invoke('console', 'loop_run_get', { loop_id: 'loop-1', run_id: newRunId }) as LoopRunSnapshot;
    expect(resumed.workspace?.threadId).toBe('wt-main');
    expect(resumed.workspace?.conversationId).not.toBe('conv-main');
    await expect.poll(() => tauriHost.getInvocations('harness_conversation_open').some((call) => call.args.conversation_id === resumed.workspace?.conversationId)).toBe(true);
    const resumedTab = page.getByRole('tab', { name: /Nightly Audit - Run 2, chat/i });
    await expect(resumedTab).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('textbox', { name: 'Task for coding agent' })).toBeVisible();
    await expect(page.getByText(/The person says: Keep backward-compatible columns/).first()).toBeVisible();
    await page.getByRole('button', { name: /^Loops/i }).click();
    await page.getByRole('button', { name: /^Nightly Audit/i }).first().click();
    await page.getByRole('region', { name: 'Run history' }).getByRole('button', { name: /^Open Run 1\b/ }).click();
    await expect(page.getByRole('heading', { name: 'Run 1', exact: true })).toBeVisible();
    await expect(page.getByText('Checked 12 modules.')).toBeVisible();
    await expect(page.getByLabel('Your answer (required)')).toHaveCount(0);
    await page.getByRole('button', { name: 'Open resumed run', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Run 2', exact: true })).toBeVisible();
    const previous = page.getByRole('button', { name: 'Previous Run', exact: true });
    await expect(previous).toBeEnabled();
    const history = tauriHost.holdCommand('loop_get');
    try {
      await previous.focus();
      await page.keyboard.press('Enter');
      await history.waitForCall;
      await expect(page.getByRole('heading', { name: 'Run 1', exact: true })).toBeVisible();
      await expect(previous).toHaveAttribute('aria-disabled', 'true');
      await expect(previous).toBeFocused();
    } finally {
      history.release();
    }
    const next = page.getByRole('button', { name: 'Next Run', exact: true });
    await expect(next).toBeEnabled();
    await next.press('Space');
    await expect(page.getByRole('heading', { name: 'Run 2', exact: true })).toBeVisible();
  });

  test('triggers manual Run now from LoopDetailPage and starts a fresh Run', async ({ page, tauriHost }) => {
    openSettledLoop(tauriHost);
    await page.goto('/console.html');
    await page.getByRole('button', { name: /^Loops/i }).click();
    await page.getByRole('button', { name: /^Nightly Audit/i }).first().click();

    await expect(page.getByRole('heading', { name: 'Nightly Audit' })).toBeVisible();
    await page.getByRole('button', { name: 'Run now' }).click();

    await expect.poll(() => tauriHost.getInvocations('loop_run_start').length).toBe(1);
    const args = tauriHost.getInvocations('loop_run_start')[0]!.args;
    expect(args).toMatchObject({ loop_id: 'loop-1' });
    expect(args).not.toHaveProperty('resume_pursuit_id');
    const runId = tauriHost.state.loops.definitions[0]!.latestRunId!;
    await expect.poll(async () => (await tauriHost.invoke('console', 'loop_run_get', { loop_id: 'loop-1', run_id: runId }) as LoopRunSnapshot).run.phase).toBe('running');
    const started = await tauriHost.invoke('console', 'loop_run_get', { loop_id: 'loop-1', run_id: runId }) as LoopRunSnapshot;
    expect(started.workspace?.threadId).toBeTruthy();
    expect(started.workspace?.threadId).not.toBe('wt-main');
    expect(started.workspace?.conversationId).toBeTruthy();
    await expect.poll(() => tauriHost.getInvocations('harness_conversation_open').some((call) => call.args.conversation_id === started.workspace?.conversationId)).toBe(true);
    await expect(page.getByRole('tab', { name: /Nightly Audit - Run 2, chat/i })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('textbox', { name: 'Task for coding agent' })).toBeVisible();
  });

  test('edits Loop configuration and saves the changed name', async ({ page, tauriHost }) => {
    openSettledLoop(tauriHost);
    await page.goto('/console.html');
    await page.getByRole('button', { name: /^Loops/i }).click();
    await page.getByRole('button', { name: /^Nightly Audit/i }).first().click();

    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    const nameInput = page.getByLabel('Name', { exact: true });
    await expect(nameInput).toHaveValue('Nightly Audit');
    await nameInput.fill('Nightly Stability Audit');
    await page.getByRole('button', { name: /^Save/i }).click();

    await expect.poll(() => tauriHost.getInvocations('loop_save').length).toBe(1);
    expect(tauriHost.getInvocations('loop_save')[0]!.args).toMatchObject({
      loop_id: 'loop-1',
      name: 'Nightly Stability Audit',
    });
    await expect(page.getByRole('heading', { name: 'Nightly Stability Audit' })).toBeVisible();
  });

  test('creates, pauses, resumes and deletes a schedule through the UI', async ({ page, tauriHost }) => {
    await page.goto('/console.html');
    await page.getByRole('button', { name: /^Loops/i }).click();
    await page.getByRole('button', { name: /^Create manually/ }).click();
    const drawer = page.getByRole('dialog', { name: 'New Loop' });
    await drawer.getByLabel('Name', { exact: true }).fill('Smoke Pipeline');
    await drawer.getByLabel('Goal', { exact: true }).fill('Keep the integration lane passing.');
    await drawer.getByRole('button', { name: 'Create Loop', exact: true }).click();
    await expect(drawer).toHaveCount(0);
    expect(tauriHost.getInvocations('loop_save')[0]?.args).toMatchObject({
      action: 'create', repository_id: 'repo-1', name: 'Smoke Pipeline',
      goal: 'Keep the integration lane passing.',
    });
    await page.getByRole('button', { name: /^Smoke Pipeline/ }).click();
    const more = page.getByRole('button', { name: 'More actions for Smoke Pipeline' });
    await more.click();
    await page.getByRole('menuitem', { name: 'Pause Loop' }).click();
    await expect.poll(() => tauriHost.state.loops.definitions.find((loop) => loop.name === 'Smoke Pipeline')?.state).toBe('paused');
    expect(tauriHost.getInvocations('loop_save').at(-1)?.args).toMatchObject({ action: 'update', state: 'paused' });
    await more.click();
    await page.getByRole('menuitem', { name: 'Resume Loop' }).click();
    await expect.poll(() => tauriHost.state.loops.definitions.find((loop) => loop.name === 'Smoke Pipeline')?.state).toBe('enabled');
    await more.click();
    await page.getByRole('menuitem', { name: 'Delete Loop' }).click();
    await page.getByRole('alertdialog').filter({ has: page.getByRole('heading', { name: 'Delete this Loop?' }) }).getByRole('button', { name: 'Delete Loop' }).click();
    await expect(page.getByRole('heading', { name: 'Loops', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Smoke Pipeline/ })).toHaveCount(0);
    expect(tauriHost.getInvocations('loop_archive')).toHaveLength(1);
    expect(tauriHost.state.loops.definitions.some((loop) => loop.name === 'Smoke Pipeline')).toBe(false);
  });

  test('deduplicates Run now while admission is pending', async ({ page, tauriHost }) => {
    openSettledLoop(tauriHost);
    await page.goto('/console.html');
    await page.getByRole('button', { name: /^Loops/i }).click();
    await page.getByRole('button', { name: /^Nightly Audit/ }).first().click();
    const pending = tauriHost.holdCommand('loop_run_start');
    try {
      await page.getByRole('button', { name: 'Run now', exact: true }).click();
      await pending.waitForCall;
      const preparing = page.getByRole('button', { name: 'Preparing...', exact: true });
      await expect(preparing).toBeDisabled();
      await preparing.evaluate((button) => { (button as HTMLButtonElement).click(); (button as HTMLButtonElement).click(); });
      expect(tauriHost.getInvocations('loop_run_start')).toHaveLength(1);
    } finally { pending.release(); }
    expect((await pending.waitForSettlement).ok).toBe(true);
    expect(tauriHost.getInvocations('loop_run_start')).toHaveLength(1);
  });

  test('leaving a pending resume fences its late workspace navigation', async ({ page, tauriHost }) => {
    await page.goto('/console.html');
    await page.getByRole('button', { name: /^Loops/i }).click();
    await page.getByRole('button', { name: /^Nightly Audit/ }).first().click();
    await page.getByRole('button', { name: 'View Run' }).click();
    await page.getByLabel('Your answer (required)').fill('Keep the compatibility column.');
    const pending = tauriHost.holdCommand('loop_run_start');
    try {
      await page.getByRole('button', { name: 'Resume Run', exact: true }).click();
      await pending.waitForCall;
      await page.getByRole('button', { name: /^Plans/i }).click();
      await expect(page.getByRole('heading', { name: 'Plans', exact: true })).toBeVisible();
    } finally { pending.release(); }
    expect((await pending.waitForSettlement).ok).toBe(true);
    const source = await tauriHost.invoke('console', 'loop_run_get', { loop_id: 'loop-1', run_id: 'run-1' }) as LoopRunSnapshot;
    await expect.poll(async () => (await tauriHost.invoke('console', 'loop_run_get', { loop_id: 'loop-1', run_id: source.run.resumedBy! }) as LoopRunSnapshot).run.phase).toBe('running');
    await expect(page.getByRole('heading', { name: 'Plans', exact: true })).toBeVisible();
    const next = await tauriHost.invoke('console', 'loop_run_get', { loop_id: 'loop-1', run_id: source.run.resumedBy! }) as LoopRunSnapshot;
    expect(tauriHost.getInvocations('harness_conversation_open').some((call) => call.args.conversation_id === next.workspace?.conversationId)).toBe(false);
  });

  test('keeps an uncertain resume answer and retries the same receipt', async ({ page, tauriHost }) => {
    await page.goto('/console.html');
    await page.getByRole('button', { name: /^Loops/i }).click();
    await page.getByRole('button', { name: /^Nightly Audit/ }).first().click();
    await page.getByRole('button', { name: 'View Run' }).click();
    const answer = page.getByLabel('Your answer (required)');
    await answer.fill('Preserve the compatibility column.');
    tauriHost.failNext('loop_run_start', { code: 'unavailable', message: 'The run could not be started.', retryable: true });
    await page.getByRole('button', { name: 'Resume Run' }).click();
    await expect(toasts(page).getByRole('alert')).toHaveText("Couldn't confirm the resume. Try again with the same answer.");
    await expect(answer).toHaveValue('Preserve the compatibility column.');
    const first = tauriHost.getInvocations('loop_run_start')[0]!.args;
    expect(first).toMatchObject({ resume_pursuit_id: 'pursuit-1', message: 'Preserve the compatibility column.' });
    expect(first.request_id).toEqual(expect.any(String));
    await page.getByRole('button', { name: 'Resume Run' }).click();
    await expect.poll(() => tauriHost.getInvocations('loop_run_start').length).toBe(2);
    expect(tauriHost.getInvocations('loop_run_start')[1]!.args).toEqual(first);
  });

  test('surfaces a retryable error banner instead of onboarding when initial loop_list fails, then recovers on retry', async ({
    page,
    tauriHost,
  }) => {
    tauriHost.failNext('loop_list', { code: 'unavailable', message: 'Engine starting.', retryable: true });
    await page.goto('/console.html');
    await expect.poll(() => tauriHost.getInvocations('loop_list').length).toBeGreaterThanOrEqual(1);
    tauriHost.failNext('loop_list', { code: 'unavailable', message: 'Engine starting.', retryable: true });
    await page.getByRole('button', { name: /^Loops/i }).click();
    await expect(toasts(page).getByText("Couldn't load Loops.")).toBeVisible();
    await expect(page.getByText('Start from a template')).toHaveCount(0);
    await toasts(page).getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByRole('button', { name: /^Nightly Audit/i }).first()).toBeVisible();
    await page.getByRole('button', { name: /^Nightly Audit/i }).first().click();
    await page.getByRole('button', { name: 'View Run' }).click();
    await expect(page.getByRole('heading', { name: 'Run 1', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Back to Loop', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Nightly Audit' })).toBeVisible();
  });

  test('creates a scheduled Loop by voice tool call and renders it live on LoopsPage', async ({
    page,
    tauriHost,
  }) => {
    await page.goto('/console.html');
    await page.getByRole('button', { name: /^Loops/i }).click();
    await expect(page.getByRole('heading', { name: 'Loops', exact: true })).toBeVisible();

    const titleBar = page.getByRole('banner').filter({ has: page.getByRole('button', { name: 'Back', exact: true }) });
    await titleBar.getByRole('button', { name: 'Start voice', exact: true }).click();
    await expect(titleBar.getByRole('button', { name: 'End call', exact: true })).toBeVisible();

    await tauriHost.emit('voice:tool_call', {
      callId: 'voice-loop-call-1',
      name: 'create_loop',
      arguments: JSON.stringify({
        project: 'Exec',
        name: 'Voice Security Sweep',
        goal: 'Scan dependencies for CVEs every weekday morning.',
        times: ['08:30'],
        weekdays: ['mon', 'tue', 'wed', 'thu', 'fri'],
        timezone: 'UTC',
      }),
    });

    await expect.poll(() => tauriHost.getInvocations('voice_tool_result').length).toBe(1);
    const toolReply = JSON.parse(String(tauriHost.getInvocations('voice_tool_result')[0]?.args.output ?? '{}')) as Record<string, unknown>;
    expect(toolReply).toMatchObject({
      ok: true,
      loopName: 'Voice Security Sweep',
      startedNow: false,
    });
    await expect(page.getByRole('button', { name: /^Voice Security Sweep/i })).toBeVisible();
    await titleBar.getByRole('button', { name: 'End call', exact: true }).click();
    await expect(titleBar.getByRole('button', { name: 'Start voice', exact: true })).toBeVisible();
  });
});

function openSettledLoop(tauriHost: PlaywrightTauriHost): void {
  const loop = tauriHost.state.loops.definitions[0]!;
  loop.latestRunPhase = 'settled';
  loop.latestRunNeedsHuman = false;
  loop.pause = null as never;
}
