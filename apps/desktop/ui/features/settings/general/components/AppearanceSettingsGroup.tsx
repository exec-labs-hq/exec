import { useThemeMode, type AppearanceMode } from '../../../../components/AppTheme.js';
import { SettingsGroup, SettingsRow, SettingsSegmented } from '../../primitives/public.js';

const APPEARANCE_OPTIONS: ReadonlyArray<{ value: AppearanceMode; label: string }> = [
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

export function AppearanceSettingsGroup(): React.JSX.Element {
  const { mode, setMode } = useThemeMode();
  return (
    <SettingsGroup title="Appearance" labelledBy="general-appearance-heading">
      <SettingsRow
        title="Theme"
        description="Applies to every Exec window on this device."
        control={<SettingsSegmented value={mode} options={APPEARANCE_OPTIONS} onChange={setMode} ariaLabel="Theme" />}
      />
    </SettingsGroup>
  );
}
