import { MemoryGlyph } from '../../../components/icons/index.js';
import { SettingsRowSkeleton } from '../../../components/skeletons/index.js';
import { isOssMode } from '../../../platform/oss/oss-mode.js';
import { useOssProviders } from '../../../platform/oss/useOssProviders.js';
import {
  SettingsButton,
  SettingsError,
  SettingsGroup,
  SettingsHeader,
  SettingsRow,
  SettingsStatus,
} from '../primitives/public.js';
import { useMemorySettings } from './runtime/useMemorySettings.js';
import { WriterRouteGroup } from './WriterRouteGroup.js';

export interface MemorySettingsPageProps {
  onOpenGeneral?: (() => void) | undefined;
}

/** Settings composition for locally stored lesson-writing preferences. */
export function MemorySettingsPage({ onOpenGeneral }: MemorySettingsPageProps): React.JSX.Element {
  const ossMode = isOssMode();
  const oss = useOssProviders();
  const openrouterConfigured = !ossMode || Boolean(oss.status?.openrouter.configured);
  const { settings, error, save } = useMemorySettings({ enabled: openrouterConfigured });

  return (
    <>
      <SettingsHeader
        id="memory-settings-heading"
        title="Memory"
        description="Choose how Exec organizes what your coding agents learn."
        icon={MemoryGlyph}
      />
      {ossMode && oss.loading && !oss.status ? (
        <SettingsGroup title="Lesson writer" labelledBy="memory-oss-heading">
          <SettingsRowSkeleton count={1} />
        </SettingsGroup>
      ) : ossMode && !openrouterConfigured ? (
        <SettingsGroup title="Lesson writer" labelledBy="memory-oss-heading">
          <SettingsRow
            title="OpenRouter API key required"
            description="Memory curation and lesson writing are stopped until an OpenRouter API key is configured."
            control={(
              <>
                <SettingsStatus label="Stopped" tone="neutral" />
                {onOpenGeneral && (
                  <SettingsButton
                    label="Configure in General"
                    variant="primary"
                    onClick={onOpenGeneral}
                  />
                )}
              </>
            )}
          />
        </SettingsGroup>
      ) : (
        <>
          {error && <SettingsError message={error} />}
          {settings && <WriterRouteGroup settings={settings} onSave={save} />}
        </>
      )}
    </>
  );
}
