import { SettingsGlyph } from '../../../components/icons/index.js';
import type { OssProviderId } from '../../../platform/oss/oss-providers.js';
import { isOssMode } from '../../../platform/oss/oss-mode.js';
import { SettingsHeader } from '../primitives/public.js';
import { AccountSettingsGroup } from './components/AccountSettingsGroup.js';
import { AppearanceSettingsGroup } from './components/AppearanceSettingsGroup.js';
import { AppUpdatesSettingsGroup } from './components/AppUpdatesSettingsGroup.js';
import { OssProvidersSettingsGroup } from './components/OssProvidersSettingsGroup.js';

/** General Settings page composition with each stateful group independently bounded. */
export function GeneralSettingsPage({ focusProvider }: { focusProvider?: OssProviderId | undefined }): React.JSX.Element {
  if (isOssMode()) {
    return (
      <>
        <SettingsHeader
          id="settings-section-heading"
          title="General"
          description="Your API keys and appearance."
          icon={SettingsGlyph}
        />
        <OssProvidersSettingsGroup focusProvider={focusProvider} />
        <AppearanceSettingsGroup />
        <AppUpdatesSettingsGroup />
      </>
    );
  }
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
      <AppUpdatesSettingsGroup />
    </>
  );
}
