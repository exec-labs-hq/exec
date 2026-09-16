import { useCallback, useEffect, useState } from 'react';

import { useOrganization } from '../../../../organization/OrganizationProvider.js';
import { normalizeCommandError } from '../../../../platform/tauri/client.js';
import {
  can,
  MAX_WORKSPACE_NAME_LENGTH,
  organizationUpdate,
  type OrganizationSummary,
} from '../../../organizations/public.js';
import { SettingsButton, SettingsError, SettingsGroup, SettingsInput, SettingsRow, SettingsStatus } from '../../primitives/public.js';
import { newOrganizationMutationKey } from '../model/organization.js';

/** Workspace identity editing with the existing reset, pending, and error lifecycle. */
export function WorkspaceGeneralSection({ organization }: { organization: OrganizationSummary }): React.JSX.Element {
  const { refresh } = useOrganization();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(organization.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => { setName(organization.name); }, [organization.name]);

  const canUpdate = can(organization, 'organization.update');
  const trimmed = name.trim();
  const valid = trimmed.length > 0 && trimmed.length <= MAX_WORKSPACE_NAME_LENGTH;
  const save = useCallback(async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const result = await organizationUpdate(organization.id, trimmed, newOrganizationMutationKey());
      if (result.operation.status === 'reconciling') setNotice('Finishing workspace update...');
      await refresh();
      setEditing(false);
    } catch (reason) {
      setError(normalizeCommandError(reason).message);
    } finally {
      setBusy(false);
    }
  }, [organization.id, refresh, trimmed]);

  return (
    <SettingsGroup title="Workspace" labelledBy="workspace-general-heading">
      <SettingsRow title="Name" description={editing ? null : organization.name} control={canUpdate && !editing ? <SettingsButton label="Edit" onClick={() => setEditing(true)} /> : undefined}>
        {editing && (
          <div className="flex items-center gap-2">
            <SettingsInput id="workspace-name" value={name} onChange={setName} ariaLabel="Workspace name" />
            <SettingsButton label="Save" variant="primary" busy={busy} busyLabel="Saving..." disabled={!valid} onClick={() => { void save(); }} />
            <SettingsButton label="Cancel" variant="quiet" onClick={() => { setEditing(false); setName(organization.name); setError(null); }} />
          </div>
        )}
      </SettingsRow>
      <SettingsRow
        title="Company verification"
        description="Only a verified domain marks this as an official company workspace."
        control={<SettingsStatus label={organization.verification_status === 'domain_verified' ? 'Verified company domain' : 'Not verified'} tone={organization.verification_status === 'domain_verified' ? 'success' : 'neutral'} />}
      />
      {notice && <p role="status" aria-live="polite" className="px-3.5 py-2.5 type-caption text-muted-foreground">{notice}</p>}
      {error && <div className="px-3.5 py-2.5"><SettingsError message={error} /></div>}
    </SettingsGroup>
  );
}
