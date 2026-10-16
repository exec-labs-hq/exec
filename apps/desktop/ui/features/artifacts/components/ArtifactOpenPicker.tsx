import { FileCode2, FilePen, Search, Trash2, X } from 'lucide-react';
import { Modal } from '../../../components/Modal.js';
import { ModeToggle } from '../../../components/ModeToggle.js';
import { LoadingIndicator } from '../../../components/LoadingIndicator.js';
import { formatTimeAgo } from '../../../components/time-ago.js';
import { useArtifactOpenPicker } from '../runtime/useArtifactOpenPicker.js';

interface ArtifactOpenPickerProps {
  threadId: string;
  onSelect: (slug: string, artifactId?: string, draft?: boolean) => Promise<string | null>;
  onDismiss: () => void;
}

const SCOPE_COPY = {
  saved: {
    heading: 'Saved in this repository',
    empty: 'No saved artifacts yet',
    detail: 'Save an artifact to find it here.',
  },
  drafts: {
    heading: 'Drafts stay local until you save them',
    empty: 'No draft artifacts',
    detail: 'Artifacts you are working on will appear here.',
  },
} as const;

export function ArtifactOpenPicker({
  threadId,
  onSelect,
  onDismiss,
}: ArtifactOpenPickerProps): React.JSX.Element {
  const picker = useArtifactOpenPicker({ threadId, onSelect, onDismiss });
  const copy = SCOPE_COPY[picker.scope];
  const ScopeIcon = picker.scope === 'drafts' ? FilePen : FileCode2;

  return (
    <Modal open bare title="Open Artifact" onClose={onDismiss} width={420}>
      <div className="flex h-[360px] flex-col">
        <div className="flex h-10 items-center gap-2 border-b border-border px-3">
          <Search size={14} aria-hidden="true" className="shrink-0 text-muted-foreground" />
          <input
            aria-label="Search artifacts"
            placeholder="Search artifacts..."
            data-autofocus="true"
            type="search"
            maxLength={256}
            value={picker.query}
            onChange={(event) => picker.search(event.target.value)}
            className="h-full min-w-0 flex-1 bg-transparent type-caption text-foreground outline-none placeholder:text-muted-foreground"
          />
          <button
            type="button"
            aria-label="Close"
            onClick={onDismiss}
            className="flex size-6 items-center justify-center rounded-sm text-muted-foreground interactive-surface hover:text-foreground"
          >
            <X size={14} />
          </button>
        </div>

        <ModeToggle
          ariaLabel="Artifact scope"
          showLabels
          className="mx-3 mt-2 w-auto"
          value={picker.scope}
          onChange={picker.chooseScope}
          items={[
            { value: 'saved', label: `Saved (${picker.savedCount})`, glyph: FileCode2 },
            { value: 'drafts', label: `Drafts (${picker.draftsCount})`, glyph: FilePen },
          ]}
        />

        <p className="mx-3 shrink-0 border-b border-border py-3 type-micro text-muted-foreground">
          {copy.heading}
        </p>

        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          {picker.state === 'loading' && (
            <div className="px-3 py-3">
              <LoadingIndicator
                label="Loading artifacts"
                labelClassName="type-caption text-muted-foreground"
              />
            </div>
          )}
          {picker.state === 'failed' && (
            <div
              role="alert"
              className="flex items-center justify-between gap-2 px-3 py-2 type-caption text-muted-foreground"
            >
              <span>Artifacts could not be loaded.</span>
              <button
                type="button"
                onClick={picker.retry}
                className="rounded-sm border border-border px-2 py-1 type-button text-foreground interactive-surface"
              >
                Retry
              </button>
            </div>
          )}
          {picker.deleteFailed && (
            <p role="alert" className="px-3 py-2 type-caption text-muted-foreground">
              That draft could not be deleted. Try again.
            </p>
          )}
          {picker.state === 'ready' && picker.totalInScope === 0 && (
            <div className="flex h-full flex-col items-center justify-center gap-2 px-6 pb-4 text-center">
              <ScopeIcon size={24} aria-hidden="true" className="mb-1 text-muted-foreground" />
              <p className="type-caption font-medium text-foreground">{copy.empty}</p>
              <p className="type-micro text-muted-foreground">{copy.detail}</p>
            </div>
          )}
          {picker.state === 'ready' && picker.totalInScope > 0 && picker.rows.length === 0 && (
            <p className="px-3 py-3 type-caption text-muted-foreground">No matching artifacts.</p>
          )}
          {picker.state === 'ready' && picker.rows.length > 0 && (
            <ul aria-label="Artifacts list" className="space-y-1">
              {picker.rows.map((item) => (
                <li key={item.slug} className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={item.missing || !item.artifactId || picker.openingSlug !== null}
                    onClick={() => void picker.open(item)}
                    className="flex min-h-14 min-w-0 flex-1 items-center gap-3 rounded-sm p-2 text-left type-caption text-foreground transition-colors interactive-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70 disabled:opacity-40"
                  >
                    <span className="flex size-8 shrink-0 items-center justify-center rounded-sm bg-muted text-muted-foreground">
                      <ScopeIcon size={16} aria-hidden="true" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{item.title}</span>
                      <span className="mt-0.5 flex items-center gap-2 type-micro text-muted-foreground">
                        {item.currentVersion > 0 && <span>Version {item.currentVersion}</span>}
                        {item.currentVersion > 0 && item.updatedAt && <span aria-hidden="true">·</span>}
                        {item.updatedAt && <span>{formatTimeAgo(item.updatedAt, Date.now())}</span>}
                      </span>
                    </span>
                  </button>
                  {picker.scope === 'drafts' && (
                    <button
                      type="button"
                      aria-label={`Delete draft ${item.title}`}
                      onClick={() => void picker.removeDraft(item)}
                      className="flex size-7 shrink-0 items-center justify-center rounded-sm text-muted-foreground interactive-surface hover:text-destructive"
                    >
                      <Trash2 size={13} />
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </Modal>
  );
}
