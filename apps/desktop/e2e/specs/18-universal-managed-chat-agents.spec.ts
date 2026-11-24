import { expect, test } from '../fixtures/test.js';
import { HARNESS_CAPABILITIES } from '../host/harness-task-handlers.js';
import type { PlaywrightTauriHost } from '../host/tauri-host.js';
import { emitHarnessEvent } from './helpers/workspace-harness-events.js';
import { openSeededChat } from './helpers/workspace-open.js';
import { toasts } from '../fixtures/toasts.js';

const EFFORTS = [{ id: 'low' }, { id: 'medium' }, { id: 'high' }] as const;

const MANAGED_ROSTER = [
  ['claude_code', 'Claude Code', 'claude', 'claude-opus-4-5', 'Claude Opus 4.5'],
  ['codex', 'Codex', 'codex', 'gpt-5.2-codex', 'GPT-5.2 Codex'],
  ['pi', 'Pi', 'pi', 'claude-sonnet-4-5', 'Claude Sonnet 4.5'],
  ['opencode', 'OpenCode', 'opencode', 'opencode-zen', 'OpenCode Zen'],
  ['copilot', 'Copilot', 'copilot', 'claude-sonnet-4.5', 'Claude Sonnet 4.5'],
  ['kimi_code', 'Kimi Code', 'kimi', 'kimi-k2-thinking', 'Kimi K2 Thinking'],
  ['grok_build', 'Grok Build', 'grok', 'grok-4-code', 'Grok 4 Code'],
  ['antigravity_cli', 'Antigravity', 'agy', 'gemini-2.5-pro-agy', 'Gemini 2.5 Pro (AGY)'],
  ['cursor', 'Cursor', 'cursor-agent', 'cursor-sonnet-4.5', 'Cursor Sonnet 4.5'],
  ['muse_code', 'Muse Code', 'muse', 'muse-spark-1.3', 'Muse Spark 1.3'],
  ['hermes', 'Hermes', 'hermes', 'hermes-gpt-4.1', 'Hermes GPT-4.1'],
  ['omp', 'OMP', 'omp', 'omp-claude-opus', 'OMP Claude Opus'],
] as const;

function configureUniversalCatalog(tauriHost: PlaywrightTauriHost): void {
  const modelsByHarness = new Map<string, Array<Record<string, unknown>>>();
  const items = MANAGED_ROSTER.map(([harnessId, displayName, binary, modelId, modelLabel]) => {
    const models = [
      { id: modelId, displayName: modelLabel, isDefault: true, efforts: [...EFFORTS], defaultEffort: 'high' },
      { id: `${modelId}-fast`, displayName: `${modelLabel} Fast`, isDefault: false, efforts: [{ id: 'low' }, { id: 'medium' }], defaultEffort: 'medium' },
    ];
    modelsByHarness.set(harnessId, models);
    return {
      harnessId,
      displayName,
      tier: 'A' as const,
      enabled: true,
      detected: true,
      version: '1.0.0',
      readiness: 'ready' as const,
      adapterVersion: '1.0.0',
      capabilities: HARNESS_CAPABILITIES,
      configuration: [
        { id: 'executable_path', title: 'Executable path', kind: 'executable_path' as const, satisfied: true, detail: `/opt/homebrew/bin/${binary}` },
      ],
      models,
      supportsLoops: true,
    };
  });

  tauriHost.overrideCommand('harness_inventory', async () => ({ op: 'inventory.refresh', items }));
  tauriHost.overrideCommand('harness_models', async (args) => {
    const harnessId = String(args.harness_id ?? 'codex');
    return { op: 'models.list', harnessId, models: modelsByHarness.get(harnessId) ?? modelsByHarness.get('codex')! };
  });

  const terminalItems = [
    ['prime_agent', 'Prime Agent', 'prime-agent'],
    ['droid', 'Droid', 'droid'],
  ].map(([slug, displayName, program], index) => ({
    id: `terminal:curated:${slug}`,
    experience: 'terminal' as const,
    source: 'curated' as const,
    displayName,
    description: `${displayName} interactive terminal session.`,
    icon: slug,
    order: index + 1,
    enabled: true,
    readiness: 'ready' as const,
    reason: null,
    version: '1.0.0',
    installationUrl: null,
    acceptsLaunchPrompt: slug === 'droid',
    canWriteLessons: slug === 'droid',
    terminal: {
      startsAs: program,
      found: true,
      location: `/opt/homebrew/bin/${program}`,
      program,
      launchArgs: [],
      probeArgs: ['--version'],
      editable: false,
    },
  }));
  const managedTerminals = MANAGED_ROSTER.map(([id, displayName, program], order) => ({
    ...terminalItems[0]!, id: `terminal:managed:${id}`, source: 'managed' as const, displayName, icon: id, order,
    acceptsLaunchPrompt: ['codex', 'copilot', 'antigravity_cli'].includes(id),
    terminal: { ...terminalItems[0]!.terminal, startsAs: program, location: `/opt/homebrew/bin/${program}`, program },
  }));
  tauriHost.overrideCommand('terminal_agent_catalog', async () => ({ revision: 1, items: terminalItems, managedTerminals }));
}

test.describe('Universal Managed Chat Agents & Curated Terminal Agents', () => {
  test('lists managed agents in both modes and curated agents only in Terminal', async ({ page, tauriHost }) => {
    configureUniversalCatalog(tauriHost);
    await openSeededChat(page);

    await page.getByRole('button', { name: /^Selected agent:/ }).click();
    const picker = page.getByRole('listbox', { name: 'Choose coding agent' });
    await expect(picker).toBeVisible();
    const modes = page.getByRole('radiogroup', { name: 'Agent mode' });
    await expect(modes.getByRole('radio', { name: 'Chat', exact: true })).toBeChecked();

    for (const [, displayName] of MANAGED_ROSTER) {
      await expect(picker.getByRole('option', { name: new RegExp(`^${displayName}(\\s+Selected)?$`) })).toBeVisible();
    }
    await expect(picker.getByRole('option', { name: 'Droid', exact: true })).toHaveCount(0);
    await modes.getByRole('radio', { name: 'Terminal', exact: true }).click();
    await expect(modes.getByRole('radio', { name: 'Terminal', exact: true })).toBeChecked();
    await expect(picker.getByRole('option').first()).toHaveText('Claude Code');
    await expect(picker.getByRole('option')).toHaveCount(MANAGED_ROSTER.length + 2);
    await expect(picker.getByRole('option', { name: 'Prime Agent', exact: true })).toBeVisible();
    await expect(picker.getByRole('option', { name: 'Droid', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');

    await page.getByRole('button', { name: 'New workspace tab' }).first().click();
    await page.getByRole('menuitem', { name: 'Agents' }).hover();
    const agentsMenu = page.getByRole('menu', { name: 'Agents' });
    await expect(agentsMenu).toBeVisible();
    await expect(agentsMenu.getByText('Managed agents', { exact: true })).toBeVisible();
    await expect(agentsMenu.getByText('Terminal agents', { exact: true })).toBeVisible();
    await expect(agentsMenu.getByRole('menuitem', { name: 'Antigravity', exact: true })).toBeVisible();
    await expect(agentsMenu.getByRole('menuitem', { name: 'Muse Code', exact: true })).toBeVisible();
    await expect(agentsMenu.getByRole('menuitem', { name: 'Prime Agent', exact: true })).toBeVisible();
    await expect(agentsMenu.getByRole('menuitem', { name: 'Droid', exact: true })).toBeVisible();
  });

  for (const [id, name, supportsPrompt] of [['codex', 'Codex', true], ['opencode', 'OpenCode', false]] as const) {
    test(`launches ${name} Terminal from the composer and delivers the prompt ${supportsPrompt ? 'as a launch argument' : 'as keystrokes once ready'}`, async ({ page, tauriHost }) => {
      configureUniversalCatalog(tauriHost);
      await openSeededChat(page);
      await page.getByRole('button', { name: /^Selected agent:/ }).click();
      await page.getByRole('radiogroup', { name: 'Agent mode' }).getByRole('radio', { name: 'Terminal', exact: true }).click();
      await page.getByRole('listbox', { name: 'Choose coding agent' }).getByRole('option', { name, exact: true }).click();

      const composer = page.getByRole('textbox', { name: 'Task for coding agent' });
      const prompt = 'Summarize the README.';
      await composer.fill(prompt);
      await composer.press('Enter');
      await expect.poll(() => tauriHost.getInvocations('pty_create_agent').map(({ args }) => args)).toMatchObject([
        { agent_id: `terminal:managed:${id}`, thread_id: 'wt-main', prompt: supportsPrompt ? prompt : null },
      ]);
      await expect(page.locator('.xterm')).toContainText('Codex Terminal Agent Ready');
      await page.getByRole('tab', { name: 'Playwright Integration, chat', exact: true }).click();
      // Without a launch prompt the text is typed in once the terminal is ready; a launch argument never types.
      if (!supportsPrompt) await expect.poll(() => tauriHost.getInvocations('pty_write').map(({ args }) => args.data)).toContain(prompt);
      else expect(tauriHost.getInvocations('pty_write')).toHaveLength(0);
      await expect(composer).toHaveValue('');
      expect(tauriHost.getInvocations('harness_session_send')).toHaveLength(0);
    });
  }

  test('runs a full Managed Chat turn on Antigravity with reasoning, tool activity, interactive approval, and streamed answer', async ({ page, tauriHost }) => {
    configureUniversalCatalog(tauriHost);
    await openSeededChat(page);

    await page.getByRole('button', { name: /^Selected agent:/ }).click();
    await page.getByRole('listbox', { name: 'Choose coding agent' }).getByRole('option', { name: 'Antigravity', exact: true }).click();
    await expect(page.getByText('Start a new chat with Antigravity?', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'New chat', exact: true }).click();

    await expect(page.getByRole('button', { name: 'Selected agent: Antigravity' })).toBeVisible();
    const modelButton = page.getByRole('button', { name: 'Selected model: Gemini 2.5 Pro (AGY), effort: High' });
    await expect(modelButton).toBeVisible();
    await modelButton.click();
    await expect(page.getByRole('dialog', { name: 'Reasoning effort' }).getByRole('slider')).toHaveAttribute('aria-valuetext', 'High');
    await page.keyboard.press('Escape');

    const input = page.getByRole('textbox', { name: 'Task for coding agent' });
    await input.fill('Verify ACP tool streaming and permissions.');
    await input.press('Enter');

    await expect.poll(() => tauriHost.getInvocations('harness_session_create').length).toBe(1);
    expect(tauriHost.getInvocations('harness_session_create')[0]?.args).toMatchObject({
      thread_id: 'wt-main',
      harness_id: 'antigravity_cli',
      model_id: 'gemini-2.5-pro-agy',
    });
    await expect.poll(() => tauriHost.getInvocations('harness_session_send').length).toBe(1);
    const sessionId = String(tauriHost.getInvocations('harness_session_send')[0]?.args.conversation_id);
    await expect(page.getByText('Processed: Verify ACP tool streaming and permissions.', { exact: true })).toBeVisible();

    const turnId = `${sessionId}-acp-turn`;
    const emit = (event: Record<string, unknown>) => emitHarnessEvent(tauriHost, event, { sessionId, turnId });

    await emit({ kind: 'turn', nativeTurnId: 'nt-agy-2', status: 'started' });
    await emit({ kind: 'reasoning_delta', itemId: 'rs-agy-1', text: 'Inspecting ACP dialect capabilities...' });
    await expect(page.getByText('Inspecting ACP dialect capabilities...')).toBeVisible();

    await emit({ kind: 'activity', itemId: 'tool-agy-1', label: 'Read protocol.ts', status: 'succeeded', detail: 'protocol.ts' });
    await expect(page.getByText('Read protocol.ts')).toBeVisible();

    await emit({
      kind: 'approval_request',
      nativeRequestId: 'req-agy-approve-1',
      title: 'Execute ACP verification check',
      summary: 'npm run typecheck',
      options: [
        { id: 'allow_once', label: 'Allow once', allows: true },
        { id: 'deny', label: 'Deny', allows: false },
      ],
    });
    await expect(page.getByRole('heading', { name: 'Execute ACP verification check' })).toBeVisible();
    await page.getByRole('radio', { name: 'Allow once' }).click();
    await page.getByRole('button', { name: 'Continue', exact: true }).click();

    await expect.poll(() => tauriHost.getInvocations('harness_session_respond').length).toBe(1);
    expect(tauriHost.getInvocations('harness_session_respond')[0]?.args).toEqual({
      conversation_id: sessionId,
      native_request_id: 'req-agy-approve-1',
      response: { decision: 'allow_once', allow: true },
    });

    const finalAnswer = 'Antigravity verified all ACP streaming invariants.';
    await emit({ kind: 'message_delta', itemId: 'msg-agy-1', text: 'Antigravity verified ' });
    await expect(page.getByText('Antigravity verified', { exact: false })).toBeVisible();
    await emit({ kind: 'message_delta', itemId: 'msg-agy-1', text: 'all ACP streaming invariants.' });
    await expect(page.getByText(finalAnswer)).toBeVisible();

    await emit({ kind: 'message_completed', itemId: 'msg-agy-1', text: finalAnswer });
    await emit({ kind: 'turn', nativeTurnId: 'nt-agy-2', status: 'completed' });
    await expect(page.getByText(finalAnswer)).toHaveCount(1);
  });

  test('spawns a Prime Agent PTY terminal tab from the Terminal section without regression', async ({ page, tauriHost }) => {
    configureUniversalCatalog(tauriHost);
    await openSeededChat(page);

    await page.getByRole('button', { name: 'New workspace tab' }).first().click();
    await page.getByRole('menuitem', { name: 'Agents' }).hover();
    await page.getByRole('menu', { name: 'Agents' }).getByRole('menuitem', { name: 'Prime Agent', exact: true }).click();

    await expect.poll(() => tauriHost.getInvocations('pty_create_agent').length).toBe(1);
    const created = tauriHost.getInvocations('pty_create_agent')[0]?.args;
    expect(created).toMatchObject({
      thread_id: 'wt-main',
      agent_id: 'terminal:curated:prime_agent',
    });

    await tauriHost.emit(`pty-data-${String(created?.id)}`, Buffer.from('Prime Agent TUI ready\r\n', 'utf8').toString('base64'));
    await expect(page.locator('.xterm')).toContainText('Prime Agent TUI ready');
  });

  test('omits working-agent badge from top bar during active turns and renders sleek actionable thread and composer errors', async ({ page, tauriHost }) => {
    configureUniversalCatalog(tauriHost);
    await openSeededChat(page);

    await page.getByRole('button', { name: 'New workspace tab' }).first().click();
    await page.getByRole('menuitem', { name: 'Agents' }).hover();
    await page.getByRole('menu', { name: 'Agents' }).getByRole('menuitem', { name: 'Kimi Code', exact: true }).click();

    const composer = page.getByRole('textbox', { name: 'Task for coding agent' });
    await composer.fill('Check Kimi Code subscription error');
    await composer.press('Enter');
    await expect.poll(() => tauriHost.getInvocations('harness_session_send').length).toBe(1);
    const sessionId = String(tauriHost.getInvocations('harness_session_send')[0]?.args.conversation_id);
    const turnId = `${sessionId}-err-turn`;
    const emit = (event: Record<string, unknown>) => emitHarnessEvent(tauriHost, event, { sessionId, turnId });

    await emit({ kind: 'turn', nativeTurnId: 'nt-kimi-1', status: 'started' });
    await emit({ kind: 'phase_changed', phase: 'working' });

    // Top bar must never render a ".1" / "1 agent working" indicator while working
    await expect(page.locator('[aria-label*="agent working"]')).toHaveCount(0);
    await expect(page.locator('[aria-label*="agents working"]')).toHaveCount(0);

    // Emit an actual vendor error and settle the turn as failed
    const exactVendorError =
      'Your current subscription does not have access to Kimi Code right now. Upgrade your plan to keep coding with Kimi Code.';
    await emit({
      kind: 'error',
      failure: {
        code: 'needs_sign_in',
        message: exactVendorError,
        retryable: true,
      },
    });
    await emit({ kind: 'turn', nativeTurnId: 'nt-kimi-1', status: 'failed' });
    await emit({ kind: 'phase_changed', phase: 'failed' });

    const threadError = toasts(page).getByRole('alert').filter({ hasText: exactVendorError });
    await expect(threadError).toBeVisible();
    await expect(threadError).toContainText(exactVendorError);

    // Also verify sleek composer ErrorNotice when session/send rejects with needs_sign_in
    tauriHost.overrideCommand('harness_session_send', async () =>
      Promise.reject({ code: 'needs_sign_in', message: 'Sign in to Kimi Code, then try again.', retryable: true }),
    );
    await composer.fill('Retry after sign-in check');
    await composer.press('Enter');

    const composerNotice = toasts(page).getByRole('alert').filter({ hasText: 'Sign in to Kimi Code, then try again.' });
    await expect(composerNotice).toBeVisible();
    await expect(composerNotice).toContainText('Sign in to Kimi Code, then try again.');
  });
});
