import { expect, test } from '../fixtures/test.js';
import { openSettings } from './support/account-menu.js';

test.describe('Phase 0: Clerk Boot, OAuth Sign-In, Organization Gate & Sign-Out Proof', () => {
  test('cold-starts signed-in Console over native Clerk FAPI transport and renders active workspace', async ({
    page,
    tauriHost,
  }) => {
    await page.goto('/console.html');

    await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible();
    await expect(page.getByRole('button', { name: /Acme Engineering/i })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Investigate flaky CI timeout', exact: true })).toBeVisible();
    await page.getByRole('button', { name: /^Projects/i }).click();
    await page.getByRole('button', { name: 'Expand exec-monorepo' }).click();
    await expect(page.getByText('Playwright Integration').first()).toBeVisible();

    expect(tauriHost.getInvocations('get_clerk_auth_epoch').length).toBeGreaterThan(0);
    expect(tauriHost.getInvocations('get_clerk_client_token').length).toBeGreaterThan(0);
    expect(tauriHost.getInvocations('clerk_fapi_request').length).toBeGreaterThan(0);
    expect(tauriHost.getInvocations('sync_clerk_session').length).toBeGreaterThan(0);
    expect(tauriHost.getInvocations('organization_bootstrap').length).toBeGreaterThan(0);
    expect(tauriHost.state.auth.session?.activeOrganizationId).toBe('org_acme123');
    expect(tauriHost.state.auth.session?.activeOrganizationRole).toBe('org:admin');
  });

  test('completes signed-out OAuth sign-in on /auth/ and persists native client token across reload', async ({
    page,
    tauriHost,
  }) => {
    tauriHost.state.fapi.signedIn = false;
    tauriHost.state.fapi.clientToken = '';
    tauriHost.state.auth.clientTokens.clear();

    await page.goto('/auth/');
    const githubBtn = page.getByRole('button', { name: 'Sign in with GitHub' });
    await expect(githubBtn).toBeVisible();
    await expect(githubBtn).toBeEnabled();

    await githubBtn.click();
    await expect(
      page.getByText("Finish signing in in your browser. You can return to Exec when you're done."),
    ).toBeVisible();
    expect(tauriHost.getInvocations('clerk_oauth_callback_url').length).toBeGreaterThanOrEqual(1);
    expect(tauriHost.getOpenedExternalUrls()[0]).toContain('https://clerk.exec.test/v1/oauth_authorize');

    // The signed-in session makes the auth window reload itself (ReloadOnAuthSessionChange). Wait for
    // that reload so the next navigation is not interrupted by it.
    const authReloaded = page.waitForEvent('load');
    await tauriHost.emit('auth:oauth-callback', 'exec://auth/callback?rotating_token_nonce=nonce_e2e_1');

    await expect(page.getByText('Opening Exec')).toBeVisible();
    await expect.poll(() => tauriHost.getInvocations('sync_clerk_session').length).toBeGreaterThan(0);
    expect(tauriHost.state.auth.clientTokens.get('clerk.exec.test')).toBe('client_jwt_e2e_1');
    await authReloaded;

    await page.goto('/console.html');
    await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible();

    // Remote authority survives; possession of the native credential alone restores it.
    expect(tauriHost.state.fapi.signedIn).toBe(true);
    tauriHost.state.auth.clientTokens.clear();
    await page.reload();
    await expect(page.getByText('Sign in to continue.')).toBeVisible();
    expect(tauriHost.state.fapi.signedIn).toBe(true);
    expect(tauriHost.state.auth.clientTokens.size).toBe(0);
  });

  test('gates Console on organization_required and creates first workspace', async ({
    page,
    tauriHost,
  }) => {
    tauriHost.state.organizations.state = 'organization_required';
    tauriHost.state.organizations.activeOrganization = null;
    tauriHost.state.organizations.memberships = [];
    tauriHost.state.fapi.activeOrganizationId = null;

    await page.goto('/console.html');
    await expect(page.getByRole('heading', { name: 'Create your workspace' })).toBeVisible();

    const nameInput = page.getByLabel('Workspace name');
    await expect(nameInput).toHaveValue('Acme Engineering');
    await nameInput.fill('Frontier Systems');
    await page.getByRole('button', { name: 'Continue' }).click();

    await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible();
    expect(tauriHost.getInvocations('organization_create')[0]?.args).toMatchObject({
      name: 'Frontier Systems',
    });
    expect(tauriHost.state.auth.session?.activeOrganizationId).toBe('org_frontiersystems99');
  });

  test('gates Console on organization_choice_required and activates chosen workspace', async ({
    page,
    tauriHost,
  }) => {
    tauriHost.state.organizations.state = 'organization_choice_required';
    tauriHost.state.organizations.activeOrganization = null;
    tauriHost.state.fapi.activeOrganizationId = null;

    await page.goto('/console.html');
    await expect(page.getByRole('heading', { name: 'Choose a workspace' })).toBeVisible();

    await page.getByRole('button', { name: /Beta Labs/i }).click();

    await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible();
    expect(tauriHost.state.auth.session?.activeOrganizationId).toBe('org_beta456');
  });

  test('opens offline Clerk UserProfile modal and completes two-phase sign-out persisting across reload', async ({
    page,
    tauriHost,
  }) => {
    await page.goto('/console.html');
    await expect(page.getByRole('button', { name: /Acme Engineering/i })).toBeVisible();
    await openSettings(page);

    const manageBtn = page.getByRole('button', { name: 'Manage account' });
    await expect(manageBtn).toBeVisible();
    await manageBtn.click();

    const profileDialog = page.getByTestId('clerk-user-profile-modal');
    await expect(profileDialog).toBeVisible();
    await page.getByTestId('close-clerk-modal').click();
    await expect(profileDialog).toBeHidden();

    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page.getByText('Sign in to continue.')).toBeVisible();

    expect(tauriHost.getInvocations('sign_out_clerk').length).toBe(1);
    expect(tauriHost.getInvocations('finish_clerk_sign_out').length).toBe(1);
    expect(tauriHost.state.auth.session).toBeNull();
    expect(tauriHost.state.auth.clientTokens.size).toBe(0);

    await page.reload();
    await expect(page.getByText('Sign in to continue.')).toBeVisible();
  });
});
