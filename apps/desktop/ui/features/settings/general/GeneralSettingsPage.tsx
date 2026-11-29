import { SettingsGlyph } from '../../../components/icons/index.js';
import { SettingsHeader } from '../primitives/public.js';
import { AccountSettingsGroup } from './components/AccountSettingsGroup.js';
import { AppearanceSettingsGroup } from './components/AppearanceSettingsGroup.js';

/** General Settings page composition with each stateful group independently bounded. */
export function GeneralSettingsPage(): React.JSX.Element {
  return (
    <>
      <SettingsHeader
        id="settings-section-heading"
        title="General"
        description="Your account and appearance."
        icon={SettingsGlyph}
      />
      <AccountSettingsGroup />
      <AppearanceSettingsGroup />
    </>
  );
}
