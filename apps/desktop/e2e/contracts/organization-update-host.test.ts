import { expect, it } from 'vitest';
import { PlaywrightTauriHost } from '../host/tauri-host.js';

it('persists an organization name across bootstrap and Clerk membership refresh', async () => {
  const host = new PlaywrightTauriHost();
  try {
    await host.invoke('console', 'organization_update', { organization_id: 'org_acme123', name: 'Recovery Engineering' });
    expect(host.state.organizations.activeOrganization?.name).toBe('Recovery Engineering');
    expect(host.state.organizations.memberships.find((entry) => entry.id === 'org_acme123')?.name).toBe('Recovery Engineering');
    expect(host.state.fapi.memberships.find((entry) => entry.organizationId === 'org_acme123')?.name).toBe('Recovery Engineering');
  } finally { await host.dispose(); }
});
