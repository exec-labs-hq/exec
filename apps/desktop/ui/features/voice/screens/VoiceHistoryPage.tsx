import { AlertDialog } from '@astryxdesign/core/AlertDialog';
import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';
import { useEffect, useMemo, useRef, useState } from 'react';

import { EmptyStateCard } from '../../../components/EmptyStateCard.js';
import { ErrorNotice } from '../../../components/ErrorNotice.js';
import { Modal } from '../../../components/Modal.js';
import { CopyGlyph, MicGlyph, NoResultsGlyph, SettingsGlyph } from '../../../components/icons/index.js';
import { PageHeader, PageScreen } from '../../../components/layout/PageSurface.js';
import { showErrorToast, showInfoToast } from '../../../components/toast.js';
import { createLogger } from '../../../platform/logging/index.js';
import { deleteVoiceHistoryEntry, type VoiceHistoryEntry } from '../../../platform/tauri/voice-history.js';
import { VoiceHistoryFilters } from '../components/VoiceHistoryFilters.js';
import { VoiceHistoryList, VoiceHistorySkeleton } from '../components/VoiceHistoryList.js';
import { formatHistoryDateTime, HISTORY_KIND_LABELS, INITIAL_HISTORY_FILTERS } from '../model/voice-history.js';
import { useVoiceHistory } from '../runtime/useVoiceHistory.js';

const log = createLogger('voice-history');
const PAUSED_TITLE = 'Voice history is paused';
const PAUSED_DESCRIPTION = 'Turn on history in Voice settings to save new transcripts.';

interface DialogEntry {
  entry: VoiceHistoryEntry;
  trigger: HTMLButtonElement;
}

interface FocusAfterClose {
  trigger?: HTMLButtonElement;
  neighboringIds?: string[];
}

function VoiceHistoryEmpty({ failed, paused, filtered, olderPage, retry, clearFilters, openSettings }: {
  failed: boolean;
  paused: boolean;
  filtered: boolean;
  olderPage: boolean;
  retry: () => void;
  clearFilters: () => void;
  openSettings: () => void;
}): React.JSX.Element {
  if (failed) {
    return <EmptyStateCard icon={MicGlyph} title="Voice history is unavailable" description="Try loading your saved transcripts again."
      action={<Button label="Try again" size="sm" variant="secondary" onClick={retry} />} />;
  }
  if (paused) {
    return <EmptyStateCard icon={MicGlyph} title={PAUSED_TITLE} description={PAUSED_DESCRIPTION}
      action={<Button label="Open Voice settings" size="sm" variant="secondary" onClick={openSettings} />} />;
  }
  if (filtered) {
    return <EmptyStateCard icon={NoResultsGlyph} title="No matching transcripts" description="Try a different search or clear the filters."
      action={<Button label="Clear filters" size="sm" variant="secondary" onClick={clearFilters} />} />;
  }
  if (olderPage) {
    return <EmptyStateCard icon={NoResultsGlyph} title="No transcripts on this page" description="Go back to see newer transcripts." />;
  }
  return <EmptyStateCard icon={MicGlyph} title="No transcripts yet" description="Your transcripts will appear after you use voice or dictation." />;
}

export function VoiceHistoryPage({ userId, onOpenSettings }: {
  userId: string | null;
  onOpenSettings: () => void;
}): React.JSX.Element {
  return (
    <PageScreen>
      <div className="@container mx-auto w-full min-w-0 max-w-6xl px-4 md:px-8">
        <PageHeader
          title="Voice history"
          subtitle="Find and reuse voice and dictation transcripts saved on this device."
          actions={<Button label="Voice settings" size="sm" variant="secondary" icon={<Icon icon={SettingsGlyph} size="xsm" color="inherit" />} onClick={onOpenSettings} />}
        />
        {userId
          ? <VoiceHistoryContent key={userId} userId={userId} onOpenSettings={onOpenSettings} />
          : <EmptyStateCard icon={MicGlyph} title="Voice history is unavailable" description="Open your account to view the history saved for it on this device." />}
      </div>
    </PageScreen>
  );
}

function VoiceHistoryContent({ userId, onOpenSettings }: {
  userId: string;
  onOpenSettings: () => void;
}): React.JSX.Element {
  const [filters, setFilters] = useState(INITIAL_HISTORY_FILTERS);
  const [search, setSearch] = useState('');
  const [reading, setReading] = useState<DialogEntry | null>(null);
  const [deleting, setDeleting] = useState<DialogEntry | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const resultsRef = useRef<HTMLDivElement>(null);
  const mounted = useRef(false);
  const focusAfterClose = useRef<FocusAfterClose | null>(null);
  const { kind, date, appName } = filters;
  const applied = useMemo(() => ({ search, kind, date, appName }), [search, kind, date, appName]);
  const { page, apps, enabled, loading, updating, failed, goNewer, goOlder, retry, removeFromPage } = useVoiceHistory(userId, applied);
  const filtered = search.trim() !== '' || kind !== 'all' || date !== 'any' || appName !== '';
  const paused = enabled === false;
  const pausedEmpty = paused && !failed && !filtered && !goNewer && !page?.entries.length;
  const readableEntry = reading?.entry;

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    const timer = setTimeout(() => setSearch(filters.search), filters.search ? 180 : 0);
    return () => clearTimeout(timer);
  }, [filters.search]);
  useEffect(() => {
    if (reading || deleting || !focusAfterClose.current) return;
    const { trigger, neighboringIds } = focusAfterClose.current;
    focusAfterClose.current = null;
    const frame = window.requestAnimationFrame(() => {
      const region = resultsRef.current;
      if (!region) return;
      if (trigger?.isConnected) {
        trigger.focus({ preventScroll: true });
        return;
      }
      for (const id of neighboringIds ?? []) {
        const next = region.querySelector<HTMLButtonElement>(`[data-voice-history-open="${CSS.escape(id)}"]`);
        if (next) {
          next.focus();
          return;
        }
      }
      region.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [deleting, reading]);

  function closeRead(): void {
    if (reading) focusAfterClose.current = { trigger: reading.trigger };
    setReading(null);
  }

  function closeDelete(): void {
    if (deleting) focusAfterClose.current = { trigger: deleting.trigger };
    setDeleting(null);
  }

  function clearFilters(): void {
    setFilters(INITIAL_HISTORY_FILTERS);
    setSearch('');
    searchRef.current?.focus();
  }

  async function copy(entry: VoiceHistoryEntry): Promise<void> {
    try {
      await navigator.clipboard.writeText(entry.text);
      if (mounted.current) showInfoToast('Transcript copied', 'voice-history:copy');
    } catch {
      log.warn('Voice history clipboard write failed');
      if (mounted.current) showErrorToast("Couldn't copy the transcript. Try again.", 'voice-history:copy');
    }
  }

  async function remove(): Promise<void> {
    if (!deleting || isDeleting) return;
    const { entry } = deleting;
    setIsDeleting(true);
    try {
      await deleteVoiceHistoryEntry(userId, entry.id);
      if (!mounted.current) return;
      const entries = page?.entries ?? [];
      const index = entries.findIndex(({ id }) => id === entry.id);
      const neighbors = index < 0 ? [] : [entries[index + 1], entries[index - 1]];
      focusAfterClose.current = { neighboringIds: neighbors.flatMap((neighbor) => neighbor ? [neighbor.id] : []) };
      removeFromPage(entry.id);
      setDeleting(null);
      showInfoToast('Transcript deleted', 'voice-history:delete');
    } catch {
      if (mounted.current) {
        closeDelete();
        showErrorToast("Couldn't delete the transcript. Try again.", 'voice-history:delete');
      }
    } finally {
      if (mounted.current) setIsDeleting(false);
    }
  }

  return (
    <>
      {paused && !pausedEmpty && (
        <p role="status" className="mb-4 type-caption text-muted-foreground">{PAUSED_TITLE}. {PAUSED_DESCRIPTION}</p>
      )}
      <VoiceHistoryFilters filters={filters} apps={apps} onChange={setFilters} searchRef={searchRef} />
      {failed && <ErrorNotice title="Couldn't load voice history" action={page?.entries.length ? { label: 'Try again', onClick: retry } : undefined} />}
      <div ref={resultsRef} tabIndex={-1} className="outline-none" role="region" aria-label="Transcripts" aria-busy={loading || updating}>
        {loading && <VoiceHistorySkeleton />}
        {!!page?.entries.length && (
          <VoiceHistoryList
            entries={page.entries}
            onRead={(entry, trigger) => setReading({ entry, trigger })}
            onCopy={(entry) => { void copy(entry); }}
            onDelete={(entry, trigger) => setDeleting({ entry, trigger })}
          />
        )}
        {updating && !page?.entries.length && <p className="px-4 py-10 text-center type-caption text-muted-foreground">Updating transcripts</p>}
        {!loading && !updating && !page?.entries.length && (
          <VoiceHistoryEmpty failed={failed} paused={pausedEmpty} filtered={filtered} olderPage={!!goNewer}
            retry={retry} clearFilters={clearFilters} openSettings={onOpenSettings} />
        )}
      </div>
      {(goNewer || goOlder) && (
        <div className="mt-6 flex flex-wrap justify-center gap-2" role="group" aria-label="History pages">
          <Button label="Newer transcripts" size="sm" variant="secondary" onClick={() => { goNewer?.(); resultsRef.current?.focus(); }} isDisabled={!goNewer} />
          <Button label="Older transcripts" size="sm" variant="secondary" onClick={() => { goOlder?.(); resultsRef.current?.focus(); }} isDisabled={!goOlder} />
        </div>
      )}
      <Modal
        open={readableEntry !== undefined}
        title={readableEntry ? `${HISTORY_KIND_LABELS[readableEntry.kind]} transcript` : 'Transcript'}
        subtitle={readableEntry ? [readableEntry.appName, formatHistoryDateTime(readableEntry.createdAt)].filter(Boolean).join(' - ') : undefined}
        onClose={closeRead}
        footer={readableEntry && <div className="flex justify-end"><Button type="button" label="Copy transcript" variant="secondary" size="sm" icon={<Icon icon={CopyGlyph} size="xsm" color="inherit" />} onClick={() => { void copy(readableEntry); }} /></div>}
      >
        {readableEntry && (
          <div role="region" aria-label="Transcript text" data-autofocus="true" tabIndex={0} className="max-h-[50dvh] select-text overflow-auto whitespace-pre-wrap wrap-anywhere rounded-sm p-2 type-prompt text-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
            {readableEntry.text}
          </div>
        )}
      </Modal>
      <AlertDialog
        isOpen={deleting !== null}
        onOpenChange={(open) => { if (!open && !isDeleting) closeDelete(); }}
        title="Delete this transcript?"
        description="This removes the transcript from Voice history."
        actionLabel="Delete transcript"
        actionVariant="destructive"
        isActionLoading={isDeleting}
        onAction={() => { void remove(); }}
      />
    </>
  );
}
