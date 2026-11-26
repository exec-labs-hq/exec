import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Icon, type IconType } from '@astryxdesign/core/Icon';
import { ErrorNotice } from '../../../../components/ErrorNotice.js';
import { IconAction } from '../../../../components/IconAction.js';
import {
  MicGlyph,
  MusicGlyph,
  NewGlyph,
  SoundEffectGlyph,
  WavesGlyph,
} from '../../../../components/icons/index.js';
import { SkeletonCircle, SkeletonLine } from '../../../../components/skeletons/index.js';
import {
  studioGeneratedAudioImport,
  studioGeneratedAudioPreviewSource,
  type GeneratedAudioEntry,
  type GeneratedAudioKind,
  type ImportedGeneratedAudio,
} from '../../../../platform/tauri/studio/generated-audio.js';
import { GENERATED_AUDIO_LABEL } from '../model/generated-audio-placement.js';
import type { AudioPreview } from '../runtime/useAudioPreview.js';
import { useGeneratedAudio } from '../runtime/useGeneratedAudio.js';
import { AudioPreviewButton, audioPreviewTime } from './AudioPreviewButton.js';
import { LibraryEmptyState } from './LibraryPanel.js';

export type PlaceGeneratedAudio = (kind: GeneratedAudioKind, asset: ImportedGeneratedAudio) => Promise<boolean>;

interface GeneratedAudioSectionProps {
  readonly projectId: string;
  readonly clientId: string;
  readonly onPlace?: PlaceGeneratedAudio | undefined;
  readonly preview?: AudioPreview | undefined;
}

const KIND_ICON: Readonly<Record<GeneratedAudioKind, IconType>> = {
  music: MusicGlyph,
  voice: MicGlyph,
  sfx: WavesGlyph,
};
const date = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const fullDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' });

export function GeneratedAudioSection({ projectId, clientId, onPlace, preview }: GeneratedAudioSectionProps) {
  const library = useGeneratedAudio(projectId, clientId);
  const previewId = preview?.state?.id;
  const stopPreview = preview?.stop;
  useLayoutEffect(() => {
    if (previewId && !library.items.some((entry) => entry.id === previewId)) stopPreview?.();
  }, [library.items, previewId, stopPreview]);
  const live = useRef(false);
  const pending = useRef(false);
  const place = useRef(onPlace);
  place.current = onPlace;
  const [adding, setAdding] = useState<string | null>(null);
  const [addError, setAddError] = useState(false);
  useEffect(() => {
    live.current = true;
    return () => { live.current = false; };
  }, []);

  async function add(entry: GeneratedAudioEntry) {
    if (!place.current || pending.current) return;
    pending.current = true;
    setAdding(entry.id);
    setAddError(false);
    try {
      const asset = await studioGeneratedAudioImport({ project_id: projectId, client_id: clientId }, entry.id);
      if (!live.current || !place.current) return;
      const placed = await place.current(entry.kind, asset);
      if (live.current && !placed) setAddError(true);
    } catch {
      if (live.current) setAddError(true);
    } finally {
      pending.current = false;
      if (live.current) setAdding(null);
    }
  }

  return (
    <section aria-label="Generated audio" className="quiet-scrollbar flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto p-3" aria-busy={library.loading}>
      {library.failed && (
        <ErrorNotice title="Generated audio could not load" action={{ label: 'Try again', onClick: library.refresh }} />
      )}
      {addError && (
        <ErrorNotice title="Could not add the audio" description="Try again." onDismiss={() => setAddError(false)} />
      )}
      {!library.loading && !library.failed && library.items.length === 0 && !library.cursor && (
        <LibraryEmptyState
          icon={SoundEffectGlyph}
          title="No generated audio yet"
          description="Music, voiceovers, and sound effects you generate in Editor appear here."
        />
      )}
      {library.loading && library.items.length === 0 && (
        <div role="status" className="overflow-hidden rounded-card border border-border bg-card/60 shadow-inset-hairline divide-rows">
          <span className="sr-only">Loading audio</span>
          {[0, 1, 2].map((idx) => (
            <div key={idx} aria-hidden="true" className="flex items-center gap-2.5 px-2.5 py-2">
              <SkeletonCircle size={24} index={idx * 2} />
              <div className="min-w-0 flex-1 space-y-1.5">
                <SkeletonLine width="55%" height={11} index={idx * 2} />
                <SkeletonLine width="75%" height={9} index={idx * 2 + 1} />
              </div>
            </div>
          ))}
        </div>
      )}
      {library.items.length > 0 && (
        <div className="overflow-hidden rounded-card border border-border bg-card/60 shadow-inset-hairline">
          <ul className="divide-rows">
            {library.items.map((entry) => {
              const label = GENERATED_AUDIO_LABEL[entry.kind];
              const kindIcon = KIND_ICON[entry.kind];
              const iso = Number.isFinite(entry.createdAt) ? new Date(entry.createdAt).toISOString() : undefined;
              return (
                <li key={entry.id} className="group flex items-center gap-2.5 px-2.5 py-2 transition-colors duration-(--duration-fast) interactive-surface focus-within:bg-muted/60">
                  {preview ? (
                    <AudioPreviewButton
                      preview={preview}
                      item={{
                        id: entry.id,
                        label,
                        durationMs: entry.durationMs,
                        source: () => studioGeneratedAudioPreviewSource(projectId, entry.id),
                      }}
                    />
                  ) : (
                    <div className="grid h-8 w-11 shrink-0 place-items-center rounded-compact-control border border-border/60 bg-muted/50 text-muted-foreground">
                      <span aria-hidden="true" className="inline-flex">
                        <Icon icon={kindIcon} size="xsm" color="inherit" />
                      </span>
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="truncate type-caption font-medium text-foreground">{label}</p>
                    <p className="truncate type-micro text-muted-foreground tabular-nums" title={fullDate.format(entry.createdAt)}>
                      {audioPreviewTime(preview, entry.id, `${(entry.durationMs / 1000).toFixed(1)}s`)}{' - '}
                      <time dateTime={iso}>{date.format(entry.createdAt)}</time>
                    </p>
                  </div>
                  {onPlace && (
                    <IconAction
                      size="compact"
                      icon={NewGlyph}
                      label={`Add ${label.toLowerCase()} to timeline`}
                      disabled={adding !== null}
                      onClick={() => { void add(entry); }}
                    />
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {library.cursor && !library.failed && (
        <Button
          label="Load more"
          variant="secondary"
          size="sm"
          isLoading={library.loading}
          onClick={library.loadMore}
          width="100%"
        />
      )}
    </section>
  );
}
