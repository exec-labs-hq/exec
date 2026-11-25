import { Icon } from '@astryxdesign/core/Icon';

import { ErrorNotice } from '../../../../components/ErrorNotice.js';
import { CheckGlyph, ImportGlyph, NewGlyph, RefreshGlyph } from '../../../../components/icons/index.js';
import { ProfileAvatar } from '../../../../components/ProfileAvatar.js';
import type { BrowserProfilesController } from '../runtime/useBrowserProfiles.js';

const ITEM_CLASS = 'flex w-full items-center gap-2 rounded-sm px-2.5 py-1.5 text-left text-foreground transition-colors interactive-surface disabled:cursor-default disabled:opacity-50 disabled:hover:bg-transparent';

interface BrowserProfileMenuSectionProps {
  controller: BrowserProfilesController;
  onClose: () => void;
  /** Opens the import from Chrome flow. */
  onImport?: () => void;
}

/**
 * The profiles at the top of the browser menu: pick the one the browser uses,
 * sync it with Chrome, add one, or import one. The menu stays open while an
 * action runs, so its progress and any error show where it was asked for.
 */
export function BrowserProfileMenuSection({ controller, onClose, onImport }: BrowserProfileMenuSectionProps): React.JSX.Element | null {
  const { profiles, active, pending, error, lastSync } = controller;
  if (!profiles) return null;

  const busy = pending !== null;
  const closeOnSuccess = (action: Promise<boolean>): void => {
    void action.then((ok) => { if (ok) onClose(); });
  };
  const synced = !busy && active !== null && lastSync?.id === active.id;

  return (
    <>
      <div role="group" aria-label="Profiles">
        {profiles.profiles.map((profile) => {
          const inUse = profile.id === profiles.activeId;
          return (
            <button
              key={profile.id}
              type="button"
              role="menuitemradio"
              aria-checked={inUse}
              disabled={busy && !inUse}
              onClick={() => (inUse ? onClose() : closeOnSuccess(controller.switchTo(profile.id)))}
              className={ITEM_CLASS}
            >
              <ProfileAvatar url={profile.picture} name={profile.name} size="sm" />
              <span className={`min-w-0 flex-1 truncate ${inUse ? 'font-semibold' : ''}`}>{profile.name}</span>
              {pending?.action === 'switch' && pending.id === profile.id && (
                <span className="text-[11px] text-muted-foreground">Switching...</span>
              )}
              {inUse && (
                <span className="text-primary">
                  <Icon icon={CheckGlyph} size="xsm" color="inherit" />
                </span>
              )}
            </button>
          );
        })}
      </div>

      {active?.chromeFolder && (
        <button type="button" role="menuitem" disabled={busy} onClick={() => void controller.sync(active.id)} className={ITEM_CLASS}>
          <span className={`text-icon-secondary ${pending?.action === 'sync' ? 'animate-spin motion-reduce:animate-none' : ''}`}>
            <Icon icon={RefreshGlyph} size="xsm" color="inherit" />
          </span>
          <span className="flex-1">{pending?.action === 'sync' ? 'Syncing with Chrome...' : 'Sync with Chrome'}</span>
          {synced && <span className="text-[11px] text-muted-foreground">Synced</span>}
        </button>
      )}
      {profiles.canAdd && (
        <button type="button" role="menuitem" disabled={busy} onClick={() => closeOnSuccess(controller.create())} className={ITEM_CLASS}>
          <span className="text-icon-secondary">
            <Icon icon={NewGlyph} size="xsm" color="inherit" />
          </span>
          <span>Add profile</span>
        </button>
      )}
      {onImport && (
        <button type="button" role="menuitem" disabled={busy} onClick={() => { onClose(); onImport(); }} className={ITEM_CLASS}>
          <span className="text-icon-secondary">
            <Icon icon={ImportGlyph} size="xsm" color="inherit" />
          </span>
          <span>Import from Chrome...</span>
        </button>
      )}
      {error && <ErrorNotice title={error} />}

      <div className="my-1 h-px bg-border" role="separator" />
    </>
  );
}
