import { useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';
import { Switch } from '@astryxdesign/core/Switch';

import { ErrorNotice } from '../../../../components/ErrorNotice.js';
import { BrowserGlyph, CheckGlyph } from '../../../../components/icons/index.js';
import { ProfileAvatar } from '../../../../components/ProfileAvatar.js';
import { Modal } from '../../../../components/Modal.js';
import {
  DEFAULT_IMPORT_SELECTION,
  IMPORT_DATA_KINDS,
  type ImportBrowser,
  type ImportSelection,
} from '../model/import-types.js';

interface ImportFromBrowserDialogProps {
  open: boolean;
  sources: ImportBrowser[];
  loadingSources: boolean;
  sourcesError: string | null;
  selectedProfilePath: string | null;
  onSelect: (path: string) => void;
  importing: boolean;
  importError: string | null;
  onCancel: () => void;
  onImport: (selection: ImportSelection) => void;
}

/**
 * Pick a browser profile and choose what to copy into the built-in browser:
 * cookies, saved passwords, and history, each on its own switch.
 */
export function ImportFromBrowserDialog({
  open,
  sources,
  loadingSources,
  sourcesError,
  selectedProfilePath,
  onSelect,
  importing,
  importError,
  onCancel,
  onImport,
}: ImportFromBrowserDialogProps): React.JSX.Element {
  const [selection, setSelection] = useState<ImportSelection>(DEFAULT_IMPORT_SELECTION);
  const anySelected = Object.values(selection).some(Boolean);
  const canImport = anySelected && selectedProfilePath !== null && !importing;

  return (
    <Modal
      open={open}
      title="Import from your browser"
      subtitle="Bring your sign-ins, passwords, and history into the built-in browser. You don't need to close your browser."
      onClose={onCancel}
      onSubmit={() => { if (canImport) onImport(selection); }}
      busy={importing}
      width={520}
      purpose="form"
      footer={(
        <div className="flex items-center justify-end gap-2">
          <Button label="Cancel" variant="secondary" size="sm" onClick={onCancel} isDisabled={importing} />
          <Button type="submit" label="Import" variant="primary" size="sm" isDisabled={!canImport} isLoading={importing} />
        </div>
      )}
    >
      {importError && <ErrorNotice title={importError} />}
      <section aria-label="Browser and profile">
        {loadingSources ? (
          <p className="px-1 py-4 type-caption text-muted-foreground">Looking for your browsers...</p>
        ) : sourcesError ? (
          <>
            <ErrorNotice title={sourcesError} />
            <p className="px-1 py-4 type-caption text-muted-foreground">Browsers unavailable.</p>
          </>
        ) : (
          <div className="flex flex-col gap-4">
            {sources.map((browser) => (
              <div key={browser.id}>
                <div className="mb-1.5 flex items-center gap-2 px-1">
                  <Icon icon={BrowserGlyph} size="xsm" color="secondary" />
                  <span className="type-hint font-medium normal-case tracking-normal text-foreground">{browser.name}</span>
                </div>
                {browser.available ? (
                  <div role="radiogroup" aria-label={`${browser.name} profiles`} className="overflow-hidden rounded-card border border-border divide-y divide-border">
                    {browser.profiles.map((profile) => {
                      const selected = profile.path === selectedProfilePath;
                      return (
                        <button
                          key={profile.id}
                          type="button"
                          role="radio"
                          aria-checked={selected}
                          onClick={() => onSelect(profile.path)}
                          className={
                            'flex w-full items-center gap-3 px-3 py-2.5 text-left transition-colors duration-(--duration-fast) '
                            + 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring '
                            + (selected ? 'bg-accent' : 'interactive-surface')
                          }
                        >
                          <span className="flex size-4 shrink-0 items-center justify-center rounded-full border border-border-strong text-primary">
                            {selected && <Icon icon={CheckGlyph} size="xsm" color="inherit" />}
                          </span>
                          <ProfileAvatar url={profile.picture} name={profile.name} />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate type-caption font-medium text-foreground">{profile.name}</span>
                            <span className="block truncate type-hint normal-case tracking-normal text-muted-foreground">
                              {profile.email
                                ? profile.email
                                : profile.cookieCount === 1 ? '1 cookie' : `${profile.cookieCount} cookies`}
                            </span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <p className="rounded-card border border-border bg-muted/40 px-3 py-2.5 type-hint normal-case tracking-normal text-muted-foreground">
                    {browser.reason ?? 'Not available.'}
                  </p>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      <section aria-label="What to import" className="mt-5 border-t border-border pt-4">
        <h3 className="mb-2 px-1 type-hint normal-case tracking-normal text-muted-foreground">What to import</h3>
        <div className="flex flex-col gap-3 px-1">
          {IMPORT_DATA_KINDS.map((kind) => (
            <Switch
              key={kind.id}
              label={kind.label}
              description={kind.description}
              labelPosition="start"
              labelSpacing="spread"
              size="sm"
              value={selection[kind.id]}
              isDisabled={importing}
              onChange={(on: boolean) => setSelection((current) => ({ ...current, [kind.id]: on }))}
            />
          ))}
        </div>
      </section>
    </Modal>
  );
}
