import { MemoryGlyph } from '../../../components/icons/index.js';
import { SettingsError, SettingsHeader } from '../primitives/public.js';
import { useMemorySettings } from './runtime/useMemorySettings.js';
import { WriterRouteGroup } from './WriterRouteGroup.js';

/** Settings composition for locally stored lesson-writing preferences. */
export function MemorySettingsPage(): React.JSX.Element {
  const { settings, error, save } = useMemorySettings();
  return (
    <>
      <SettingsHeader
        id="memory-settings-heading"
        title="Memory"
        description="Choose how Exec organizes what your coding agents learn."
        icon={MemoryGlyph}
      />
      {error && <SettingsError message={error} />}
      {settings && <WriterRouteGroup settings={settings} onSave={save} />}
    </>
  );
}
