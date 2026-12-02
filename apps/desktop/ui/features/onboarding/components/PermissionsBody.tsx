import { useLayoutEffect } from 'react';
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

export function PermissionsBody({ onReadyChange }: { onReadyChange?: (ready: boolean) => void }): React.JSX.Element {
  const grants = usePermissionGrants();
  const { permissions } = grants;
  const ready = permissions?.platform === 'unsupported'
    || (permissions?.platform === 'macos' && ONBOARDING_GRANTS.every(({ state }) => permissions[state] === 'granted'));
  useLayoutEffect(() => {
    onReadyChange?.(ready);
    return () => onReadyChange?.(false);
  }, [onReadyChange, ready]);

  return (
    <>
      <SettingsGroup title="System access" labelledBy="onboarding-permissions-heading">
        {permissions?.platform === 'unsupported'
          ? <SettingsEmpty title="Nothing to allow" description="This computer does not ask for these permissions." />
          : ONBOARDING_GRANTS.map((grant) => <PermissionGrantRow key={grant.id} grant={grant} {...grants} />)}
      </SettingsGroup>
      {permissions?.platform === 'macos' && !ready && (
        <p className="mt-2 type-hint normal-case tracking-normal text-muted-foreground">Allow all three permissions to continue.</p>
      )}
    </>
  );
}
