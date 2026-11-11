/** Every macOS grant Exec can use, as rows the user can act on. */
import { ShieldGlyph } from '../../../components/icons/index.js';
import { SettingsGroup, SettingsHeader } from '../primitives/public.js';
import { GRANTS, PermissionGrantRow, usePermissionGrants } from './permission-grants.js';

export function PermissionsSettingsPage(): React.JSX.Element {
  const grants = usePermissionGrants();
  const systemAccessUnsupported = grants.permissions?.platform === 'unsupported';

  return (
    <>
      <SettingsHeader
        id="settings-section-heading"
        title="Permissions"
        description="Exec confirms the access granted to this Mac. Each feature checks only the permission it needs."
        icon={ShieldGlyph}
      />

      {!systemAccessUnsupported && (
        <SettingsGroup title="System access" labelledBy="permissions-system-heading">
          {GRANTS.map((grant) => (
            <PermissionGrantRow key={grant.id} grant={grant} {...grants} />
          ))}
        </SettingsGroup>
      )}
    </>
  );
}
