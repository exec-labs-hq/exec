import { expect, test } from '../fixtures/test.js';
import { HARNESS_CAPABILITIES } from '../host/harness-task-handlers.js';
import { openRecoverySettings } from './recovery-helpers.js';

test.describe('Settings > Agents: Sign-In, Live Ping & Plain-English Error UX', () => {
  test('verifies live ping before enabling, blocks billing/card lapses with plain English, and completes sign-in to enable', async ({
    page,
    tauriHost,
  }) => {
    const items = [
      {
        harnessId: 'kimi_code',
        displayName: 'Kimi Code',
        tier: 'A' as const,
        enabled: false,
        detected: true,
        version: '2.3.1',
        readiness: 'ready' as const,
        adapterVersion: 'kimi-acp-v2',
        capabilities: HARNESS_CAPABILITIES,
        configuration: [
          {
            id: 'executable_path',
            title: 'Kimi Code command line tool',
            kind: 'executable_path' as const,
            satisfied: true,
            detail: 'Version 2.3.1',
          },
          {
            id: 'sign_in',
            title: 'Kimi Code account',
            kind: 'sign_in' as const,
            satisfied: true,
            detail: 'Kimi Code configuration found on this Mac.',
          },
        ],
        models: [],
      },
      {
        harnessId: 'claude_code',
        displayName: 'Claude Code',
        tier: 'A' as const,
        enabled: false,
        detected: true,
        version: '2.1.112',
        readiness: 'needs_sign_in' as const,
        adapterVersion: 'claude-sdk-v2',
        capabilities: HARNESS_CAPABILITIES,
        configuration: [
          {
            id: 'sign_in',
            title: 'Claude account',
            kind: 'sign_in' as const,
            satisfied: false,
            detail: 'Sign in to Claude Code or add an API key below.',
          },
          {
            id: 'api_key',
            title: 'Claude Code API key',
            kind: 'api_key' as const,
            satisfied: false,
            detail: 'Add an API key in Exec to start Claude Code sessions.',
          },
        ],
        models: [{ id: 'sonnet', displayName: 'Claude Sonnet 4.6', isDefault: true }],
      },
    ];

    tauriHost.overrideCommand('harness_inventory', async () => ({
      op: 'inventory.refresh',
      items,
    }));
    tauriHost.overrideCommand('harness_verify_connection', async (args) => {
      const harnessId = String(args.harness_id ?? '');
      if (harnessId === 'kimi_code') {
        return {
          check: {
            harnessId: 'kimi_code',
            status: 'billing_required',
            ok: false,
            headline: 'Billing or plan needs attention',
            message:
              "Kimi Code couldn't run a test request because your active plan, credits, or payment method needs attention. Update your billing or subscription in your Kimi Code account, then try again.",
            suggestedAction: 'billing',
            latencyMs: 320,
            checkedAtMs: Date.now(),
          },
          inventory: { op: 'inventory.refresh', items },
        };
      }
      const claude = items.find((item) => item.harnessId === 'claude_code')!;
      if (args.enable_on_success) {
        claude.enabled = true;
        claude.readiness = 'ready';
        claude.configuration[0]!.satisfied = true;
      }
      return {
        check: {
          harnessId: 'claude_code',
          status: 'ready',
          ok: true,
          headline: 'Connected and ready',
          message:
            'Claude Code answered a live test request and is ready to handle coding tasks.',
          modelUsed: 'Claude Sonnet 4.6',
          latencyMs: 640,
          checkedAtMs: Date.now(),
        },
        inventory: { op: 'inventory.refresh', items },
      };
    });

    await page.goto('/console.html');
    const settings = await openRecoverySettings(page, 'Agents');

    // Confirm Command Code is completely absent from the catalog.
    await expect(settings).not.toContainText('Command Code');

    // 1. Open Kimi Code and attempt Enable -> blocked with plain-English billing card.
    await settings.getByRole('button', { name: /Kimi Code/ }).click();
    await expect(settings.getByRole('button', { name: 'Sign in again', exact: true })).toBeVisible();
    await expect(settings.getByRole('button', { name: 'Test connection', exact: true })).toBeVisible();

    await settings.getByRole('button', { name: 'Enable', exact: true }).click();
    await expect(settings.getByText('Billing or plan needs attention', { exact: true })).toBeVisible();
    await expect(settings.getByText(/payment method needs attention/)).toBeVisible();
    await expect(settings.getByRole('button', { name: 'Enable', exact: true })).toBeVisible();

    // 2. Return to All agents, open Claude Code -> Sign in -> Verify & Enable -> Connected and ready.
    await settings.getByRole('button', { name: 'All agents', exact: true }).click();
    await settings.getByRole('button', { name: /Claude Code/ }).click();
    await settings.getByRole('button', { name: 'Sign in', exact: true }).click();
    expect(tauriHost.getInvocations('harness_start_sign_in')).toHaveLength(1);
    await expect(settings.getByText('Finish signing in to Claude Code', { exact: true })).toBeVisible();

    await settings.getByRole('button', { name: 'Verify & Enable', exact: true }).click();
    await expect(settings.getByText('Connected and ready', { exact: true })).toBeVisible();
    await expect(settings.getByText(/Claude Sonnet 4\.6 - 640 ms/)).toBeVisible();
    await expect(settings.getByRole('button', { name: 'Disable', exact: true })).toBeVisible();
  });
});
