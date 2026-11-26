import { useMemo, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';

import { ErrorNotice } from '../../../../components/ErrorNotice.js';
import { XGlyph } from '../../../../components/icons/index.js';
import { Modal } from '../../../../components/Modal.js';
import { SiteIcon } from '../../../../components/SiteIcon.js';
import { SettingsInput } from '../../primitives/public.js';
import { formatWhen, hostOf, siteOf } from '../model/format.js';
import { useBrowsingHistory } from '../useBrowsingHistory.js';
import { useSiteIcons } from '../useSiteIcons.js';

interface BrowsingHistoryDialogProps {
  open: boolean;
  onClose: () => void;
}

/** The built-in browser's history: search it, remove a page, or clear it all. */
export function BrowsingHistoryDialog({ open, onClose }: BrowsingHistoryDialogProps): React.JSX.Element {
  const history = useBrowsingHistory(open);
  const sites = useMemo(() => history.entries.map((entry) => siteOf(entry.url)), [history.entries]);
  const icons = useSiteIcons(sites);
  const [confirmClear, setConfirmClear] = useState(false);
  const [clearing, setClearing] = useState(false);

  const clear = (): void => {
    if (!confirmClear) {
      setConfirmClear(true);
      return;
    }
    setClearing(true);
    void history.clearAll()
      .catch(() => false)
      .finally(() => {
        setClearing(false);
        setConfirmClear(false);
      });
  };

  return (
    <Modal
      open={open}
      title="History"
      subtitle="Pages you opened in the built-in browser over the last 90 days."
      onClose={() => { setConfirmClear(false); onClose(); }}
      width={560}
      purpose="info"
      footer={(
        <div className="flex items-center justify-between gap-2">
          <Button
            label={confirmClear ? 'Clear all history?' : 'Clear history'}
            variant={confirmClear ? 'destructive' : 'secondary'}
            size="sm"
            onClick={clear}
            isLoading={clearing}
            isDisabled={history.entries.length === 0 && !history.query}
          />
          <Button label="Done" variant="secondary" size="sm" onClick={onClose} />
        </div>
      )}
    >
      {history.error && <ErrorNotice title={history.error} />}
      <SettingsInput
        id="browser-history-search"
        type="search"
        value={history.query}
        onChange={history.setQuery}
        placeholder="Search history"
        ariaLabel="Search history"
      />
      <div className="-mx-1 mt-3 max-h-96 overflow-y-auto">
        {history.entries.length === 0 ? (
          <p className="px-1 py-4 type-caption text-muted-foreground">
            {history.loading ? 'Loading history...' : history.query ? 'No pages match.' : 'No history yet.'}
          </p>
        ) : (
          <ul aria-label="History" className="divide-y divide-border">
            {history.entries.map((entry, index) => (
              <li key={entry.url} className="flex items-center gap-3 px-1 py-1.5">
                <SiteIcon url={icons[sites[index] ?? '']} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate type-caption text-foreground">{entry.title || entry.url}</span>
                  <span className="block truncate type-hint normal-case tracking-normal text-muted-foreground">
                    {hostOf(entry.url)} - {formatWhen(entry.lastVisitMs)}
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => history.remove(entry)}
                  aria-label={`Remove ${entry.title || entry.url} from history`}
                  className="flex size-6 shrink-0 items-center justify-center rounded-sm text-icon-secondary transition-colors interactive-surface hover:text-danger"
                >
                  <Icon icon={XGlyph} size="xsm" color="inherit" />
                </button>
              </li>
            ))}
          </ul>
        )}
        {history.hasMore && (
          <div className="flex justify-center py-2">
            <Button label="Show more" variant="secondary" size="sm" onClick={history.loadMore} isLoading={history.loading} />
          </div>
        )}
      </div>
    </Modal>
  );
}
