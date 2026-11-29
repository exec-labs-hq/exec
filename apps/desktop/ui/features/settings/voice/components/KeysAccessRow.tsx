import { usePermissionGrants } from '../../components/permission-grants.js';
import { SettingsButton, SettingsRow } from '../../primitives/public.js';

/**
 * Tells the person why the talk and dictation keys do nothing, and fixes it in one click.
 *
 * Why: macOS only lets Exec see a held key once Input Monitoring is allowed. Without it the keys fail
 * silently, which looks like a broken feature. It shows only while that access is missing.
 */
export function KeysAccessRow(): React.JSX.Element | null {
  const { permissions, settingUp, setup } = usePermissionGrants();
  if (permissions?.inputMonitoring !== 'not_granted') return null;
  return (
    <SettingsRow
      title="Allow Input Monitoring"
      description="Exec needs it to notice the keys you hold to talk or dictate. Until it is allowed, those keys do nothing."
      control={(
        <SettingsButton
          label="Allow"
          variant="primary"
          disabled={settingUp === 'input_monitoring'}
          onClick={() => void setup('input_monitoring')}
        />
      )}
    />
  );
}
