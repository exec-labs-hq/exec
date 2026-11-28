import { useThemeMode } from '../../../../components/AppTheme.js';
import { SettingsGroup, SettingsRow } from '../../primitives/public.js';
import { ThemePicker } from './ThemePicker.js';

export function AppearanceSettingsGroup(): React.JSX.Element {
  const { theme, setTheme } = useThemeMode();
  return (
    <SettingsGroup title="Appearance" labelledBy="general-appearance-heading">
      <SettingsRow title="Theme" description="Applies to every Exec window on this device.">
        <ThemePicker value={theme} onChange={setTheme} />
      </SettingsRow>
    </SettingsGroup>
  );
}
