import { useState } from 'react';
import { AlertDialog } from '@astryxdesign/core/AlertDialog';

import { BrowserGlyph } from '../../../components/icons/index.js';
import { SettingsButton, SettingsError, SettingsGroup, SettingsHeader, SettingsRow, SettingsStatus } from '../primitives/public.js';
import { BrowserProfilesGroup } from './components/BrowserProfilesGroup.js';
import { BrowsingHistoryDialog } from './components/BrowsingHistoryDialog.js';
import { ImportFromBrowserDialog } from './components/ImportFromBrowserDialog.js';
import { SavedPasswordsDialog } from './components/SavedPasswordsDialog.js';
import { importSummary } from './model/format.js';
import { useBrowserSettings } from './useBrowserSettings.js';

export interface BrowserSettingsPageProps {
  autoOpenImport?: boolean;
}

/** Settings for the built-in browser: import, passwords, history, and clearing data. */
export function BrowserSettingsPage({ autoOpenImport = false }: BrowserSettingsPageProps = {}): React.JSX.Element {
  const state = useBrowserSettings({ autoOpenImport });
  const [passwordsOpen, setPasswordsOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);

  return (
    <>
      <SettingsHeader
        id="browser-settings-heading"
        title="Browser Control"
        description="Browse inside Exec. Sign in once, and keep the browser's data on this device and apart from your Exec session."
        icon={BrowserGlyph}
      />

      <BrowserProfilesGroup
        onImport={state.openImport}
        importStatus={state.importResult === null ? null : importSummary(state.importResult)}
      />

      <SettingsGroup title="Passwords and history" note="For the profile in use" labelledBy="browser-personal-heading">
        <SettingsRow
          title="Saved passwords"
          description="Passwords the built-in browser saved, kept in your macOS Keychain."
          control={<SettingsButton label="Manage" onClick={() => setPasswordsOpen(true)} />}
        />
        <SettingsRow
          title="History"
          description="Pages you opened in the built-in browser over the last 90 days."
          control={<SettingsButton label="View" onClick={() => setHistoryOpen(true)} />}
        />
      </SettingsGroup>

      <SettingsGroup title="Browsing data" labelledBy="browser-data-heading">
        <SettingsRow
          title="Clear browsing data"
          description="Remove history, cookies, cache, and site data of the profile in use. Saved passwords, other profiles, and your Exec sign-in stay."
          control={<>
            {state.clearedAt !== null && <SettingsStatus label="Cleared" tone="neutral" />}
            <SettingsButton label="Clear" variant="danger" onClick={state.requestClear} />
          </>}
        />
        {state.clearError && <SettingsError message={state.clearError} />}
      </SettingsGroup>

      <ImportFromBrowserDialog
        open={state.importOpen}
        sources={state.sources}
        loadingSources={state.loadingSources}
        sourcesError={state.sourcesError}
        selectedProfilePath={state.selectedProfilePath}
        onSelect={state.selectProfile}
        importing={state.importing}
        importError={state.importError}
        onCancel={state.closeImport}
        onImport={state.runImport}
      />

      <SavedPasswordsDialog open={passwordsOpen} onClose={() => setPasswordsOpen(false)} />
      <BrowsingHistoryDialog open={historyOpen} onClose={() => setHistoryOpen(false)} />

      <AlertDialog
        isOpen={state.clearPending}
        onOpenChange={(open) => { if (!open && !state.clearing) state.cancelClear(); }}
        title="Clear browsing data?"
        description="History, cookies, cache, and site data of the profile in use are removed. Saved passwords, other profiles, and your Exec sign-in are not affected."
        actionLabel="Clear data"
        cancelLabel="Cancel"
        actionVariant="destructive"
        isActionLoading={state.clearing}
        onAction={state.confirmClear}
        width={440}
      />
    </>
  );
}
