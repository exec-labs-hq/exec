import { GRANTS, PermissionGrantRow, SettingsEmpty, SettingsGroup, usePermissionGrants } from '../../settings/public.js';

/**
 * The grants voice and dictation need, as the same rows Settings > Permissions shows.
 * Screen Recording is left for Settings: nothing taught here needs it, and its consent is long.
 * Each reason is cut to one line, since setup is a glance; Settings keeps the full wording.
 */
const WHY: Readonly<Record<string, string>> = {
  microphone: 'So Exec can hear you.',
  accessibility: 'So dictation can type into other apps.',
  input_monitoring: 'So your talk keys work in any app.',
};
const ONBOARDING_GRANTS = GRANTS.flatMap((grant) => {
  const why = WHY[grant.id];
  return why ? [{ ...grant, description: why }] : [];
});

export function PermissionsBody(): React.JSX.Element {
  const grants = usePermissionGrants();
  return (
    <SettingsGroup title="System access" labelledBy="onboarding-permissions-heading">
      {grants.permissions?.platform === 'unsupported'
        ? <SettingsEmpty title="Nothing to allow" description="This computer does not ask for these permissions." />
        : ONBOARDING_GRANTS.map((grant) => <PermissionGrantRow key={grant.id} grant={grant} {...grants} />)}
    </SettingsGroup>
  );
}
