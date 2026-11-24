import { mintClerkSessionJwt } from '../fixtures/clerk-fapi.js';
import { countMainFrameNavigations, installAuthEventProbe, readAuthEventProbe } from '../fixtures/auth-event-probes.js';
import { expect, test } from '../fixtures/test.js';
import { toasts } from '../fixtures/toasts.js';

test.describe('Phase 0.5: Auth Races, Epoch Fencing, Role Downgrades & Multi-Window Isolation', () => {
  test('offline remote revocation failure during sign-out still clears local session and stays signed out', async ({
    page,
    tauriHost,
  }) => {
    tauriHost.state.fapi.offlineRevocationFailure = true;

    await page.goto('/console.html');
    await page.getByRole('button', { name: 'Settings' }).click();
    const providerRevocation = tauriHost.holdCommand('clerk_fapi_request');
    await page.getByRole('button', { name: 'Sign out' }).click();
    const revokeRequest = await providerRevocation.waitForCall;
    expect(revokeRequest.request).toMatchObject({
      logout: true,
      headers: expect.arrayContaining([['authorization', 'Bearer client_jwt_e2e_1']]),
    });
    providerRevocation.release();
    await expect(providerRevocation.waitForSettlement).resolves.toMatchObject({ ok: true, value: { status: 503 } });

    await expect(page.getByText('Sign in to continue.')).toBeVisible();
    expect(tauriHost.getInvocations('sign_out_clerk').length).toBe(1);
    expect(tauriHost.getInvocations('finish_clerk_sign_out').length).toBe(1);
    expect(tauriHost.state.auth.logoutPending).toBe(false);
    expect(tauriHost.state.auth.session).toBeNull();
    expect(tauriHost.state.auth.clientTokens.size).toBe(0);
    expect(tauriHost.state.fapi.signedIn).toBe(true);

    await page.reload();
    await expect(page.getByText('Sign in to continue.')).toBeVisible();
    expect(tauriHost.state.fapi.signedIn).toBe(true);
    expect(tauriHost.state.auth.clientTokens.size).toBe(0);
  });

  test('delayed pre-logout sync_clerk_session and save_clerk_client_token replayed after finish_clerk_sign_out are rejected as auth_stale', async ({
    page,
    tauriHost,
  }) => {
    await page.goto('/console.html');
    await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible();

    const preLogoutEpoch = tauriHost.state.auth.transitionGeneration;
    const preLogoutToken = mintClerkSessionJwt(tauriHost.state.fapi);
    const preLogoutUser = structuredClone(tauriHost.state.auth.session!.user);
    const inFlightPublication = tauriHost.holdCommand('sync_clerk_session');
    await tauriHost.emitTo('console', 'auth:refresh-required', {});
    const heldRequest = await inFlightPublication.waitForCall;
    expect(heldRequest.session).toMatchObject({ auth_epoch: preLogoutEpoch });

    await page.getByRole('button', { name: 'Settings' }).click();
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page.getByText('Sign in to continue.')).toBeVisible();
    inFlightPublication.release();
    await expect(inFlightPublication.waitForSettlement).resolves.toMatchObject({
      ok: false, error: { code: 'auth_stale' },
    });

    const postLogoutEpoch = tauriHost.state.auth.transitionGeneration;
    expect(postLogoutEpoch).toBe(preLogoutEpoch + 3);

    await expect(
      tauriHost.invoke('console', 'sync_clerk_session', {
        session: {
          token: preLogoutToken,
          expires_at: Math.floor(Date.now() / 1000) + 3600,
          user: preLogoutUser,
          auth_epoch: preLogoutEpoch,
        },
      }),
    ).rejects.toMatchObject({ code: 'auth_stale' });

    await expect(
      tauriHost.invoke('console', 'save_clerk_client_token', {
        key: '__clerk_client_jwt',
        value: 'stale_client_token',
        publishable_key: 'pk_test_Y2xlcmsuZXhlYy50ZXN0JA==',
        auth_epoch: preLogoutEpoch,
      }),
    ).rejects.toMatchObject({ code: 'auth_stale' });

    expect(tauriHost.state.auth.session).toBeNull();
    expect(tauriHost.state.auth.clientTokens.size).toBe(0);
  });

  test('role-only downgrade (org:admin -> org:member) increments authEpoch without emitting reload events and fences stale admin epoch', async ({
    page,
    tauriHost,
  }) => {
    await page.goto('/console.html');
    await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible();

    const adminEpoch = tauriHost.state.auth.transitionGeneration;
    expect(tauriHost.state.auth.session?.activeOrganizationRole).toBe('org:admin');
    const initialProbe = await installAuthEventProbe(page, 'console');
    const navigations = countMainFrameNavigations(page);

    tauriHost.state.fapi.activeOrganizationRole = 'org:member';
    const memberMembership = tauriHost.state.fapi.memberships.find((m) => m.organizationId === 'org_acme123');
    if (memberMembership) memberMembership.role = 'org:member';

    await tauriHost.emitTo('console', 'auth:refresh-required', {});
    await expect.poll(() => tauriHost.state.auth.session?.activeOrganizationRole).toBe('org:member');
    expect(tauriHost.state.auth.transitionGeneration).toBe(adminEpoch + 1);

    await expect(
      tauriHost.invoke('console', 'save_clerk_client_token', {
        key: '__clerk_client_jwt',
        value: 'admin_epoch_token',
        publishable_key: 'pk_test_Y2xlcmsuZXhlYy50ZXN0JA==',
        auth_epoch: adminEpoch,
      }),
    ).rejects.toMatchObject({ code: 'auth_stale' });
    expect(navigations()).toBe(0);
    expect(await readAuthEventProbe(page)).toEqual({
      bootId: initialProbe.bootId,
      any: ['auth:refresh-required'],
      scoped: ['auth:refresh-required'],
    });
  });

  test('organization switch mid-stream emits auth:workspace-changed and re-bootstraps Console to the new organization', async ({
    page,
    tauriHost,
  }) => {
    await page.goto('/console.html');
    await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible();

    const initialBootstrapCalls = tauriHost.getInvocations('organization_bootstrap').length;
    const navigations = countMainFrameNavigations(page);

    tauriHost.state.fapi.activeOrganizationId = 'org_beta456';
    tauriHost.state.fapi.activeOrganizationRole = 'org:member';
    await tauriHost.emitTo('console', 'auth:refresh-required', {});

    await expect
      .poll(() => tauriHost.getInvocations('organization_bootstrap').length)
      .toBeGreaterThan(initialBootstrapCalls);
    expect(tauriHost.state.auth.session?.activeOrganizationId).toBe('org_beta456');
    expect(tauriHost.state.organizations.activeOrganization?.name).toBe('Beta Labs');
    await expect(page.getByRole('button', { name: /Beta Labs/i })).toBeVisible();
    await expect(page.getByRole('button', { name: /Acme Engineering/i })).toHaveCount(0);
    expect(navigations()).toBe(0);
  });

  test('auth storage read failure surfaces ClerkStorageNotice recovery banner and Reset recovers', async ({
    page,
    tauriHost,
  }) => {
    tauriHost.state.auth.storageReadError = true;

    await page.goto('/console.html');
    await expect(
      toasts(page).getByText("Couldn't read your saved sign-in. Try again or reset your saved sign-in."),
    ).toBeVisible();

    tauriHost.state.auth.storageReadError = false;
    await page.getByRole('button', { name: 'Try again' }).first().click();

    await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible();
  });

  test('completes OAuth then targets Console notifications without reloading the auth window', async ({
    context,
    page,
    tauriHost,
  }) => {
    tauriHost.state.fapi.signedIn = false;
    tauriHost.state.fapi.clientToken = '';
    tauriHost.state.auth.clientTokens.clear();

    await page.goto('/console.html');
    await expect(page.getByText('Sign in to continue.')).toBeVisible();

    const authPage = await context.newPage();
    await authPage.goto('/auth/');
    await expect(authPage.getByRole('button', { name: 'Sign in with GitHub' })).toBeEnabled();
    const consoleProbe = await installAuthEventProbe(page, 'console');
    const authProbe = await installAuthEventProbe(authPage, 'auth');
    await tauriHost.emitTo('console', 'auth:refresh-required', {});
    expect(await readAuthEventProbe(page)).toEqual({
      bootId: consoleProbe.bootId, any: ['auth:refresh-required'], scoped: ['auth:refresh-required'],
    });
    expect(await readAuthEventProbe(authPage)).toEqual({
      bootId: authProbe.bootId, any: ['auth:refresh-required'], scoped: [],
    });
    await authPage.getByRole('button', { name: 'Sign in with GitHub' }).click();
    await expect(
      authPage.getByText("Finish signing in in your browser. You can return to Exec when you're done."),
    ).toBeVisible();

    // The pinned SDK deliberately follows its configured fallback URL after OAuth.
    const oauthRedirect = authPage.waitForNavigation({ waitUntil: 'load' });
    await tauriHost.emit('auth:oauth-callback', 'exec://auth/callback?rotating_token_nonce=nonce_e2e_1');
    await oauthRedirect;

    await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible();
    await expect(authPage.getByText('Opening Exec')).toBeVisible();
    const settledAuthProbe = await installAuthEventProbe(authPage, 'auth');
    const initiatorNavigations = countMainFrameNavigations(authPage);
    const consoleReload = page.waitForNavigation({ waitUntil: 'load' });
    await tauriHost.emitTo('console', 'auth:session-changed', {});
    await consoleReload;
    await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toBeVisible();
    expect(initiatorNavigations()).toBe(0);
    expect(await readAuthEventProbe(authPage)).toEqual({
      bootId: settledAuthProbe.bootId,
      any: ['auth:session-changed'],
      scoped: [],
    });
    await authPage.close();
  });
});
