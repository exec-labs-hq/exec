import { Icon } from '@astryxdesign/core/Icon';
import { useId } from 'react';

import { IconAction } from '../../../components/IconAction.js';
import { CopyGlyph, ForgetGlyph, KeyboardGlyph, MicGlyph } from '../../../components/icons/index.js';
import { SkeletonLine } from '../../../components/skeletons/primitives/public.js';
import type { VoiceHistoryEntry } from '../../../platform/tauri/voice-history.js';
import { formatHistoryDateTime, formatHistoryTime, groupVoiceHistory, HISTORY_KIND_LABELS } from '../model/voice-history.js';

const listClass = 'divide-rows rounded-card border border-border bg-card/60 shadow-inset-hairline';

interface RowActions {
  onRead: (entry: VoiceHistoryEntry, trigger: HTMLButtonElement) => void;
  onCopy: (entry: VoiceHistoryEntry) => void;
  onDelete: (entry: VoiceHistoryEntry, trigger: HTMLButtonElement) => void;
}

function VoiceHistoryRow({ entry, position, onRead, onCopy, onDelete }: RowActions & {
  entry: VoiceHistoryEntry;
  position: number;
}): React.JSX.Element {
  const previewId = useId();
  const kind = HISTORY_KIND_LABELS[entry.kind];
  const time = formatHistoryTime(entry.createdAt);
  const description = [`transcript ${position}`, kind, time, entry.appName].filter(Boolean).join(', ');
  const preview = Array.from(entry.text.slice(0, 240)).slice(0, 120).join('');
  return (
    <li className="group relative grid min-w-0 gap-1 px-3 py-3 first:rounded-t-card last:rounded-b-card interactive-surface @sm:grid-cols-[minmax(0,1fr)_auto] @sm:gap-3 @sm:px-4">
      <button
        type="button"
        data-voice-history-open={entry.id}
        aria-label={`Open ${description}`}
        aria-describedby={previewId}
        aria-haspopup="dialog"
        className="flex min-w-0 items-start gap-3 text-left outline-none after:absolute after:inset-0 after:rounded-sm focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring"
        onClick={(event) => {
          // WebKit does not focus buttons on click. The dialog needs its opener.
          event.currentTarget.focus({ preventScroll: true });
          onRead(entry, event.currentTarget);
        }}
      >
        <span className="mt-0.5 hidden size-8 shrink-0 place-items-center rounded-sm border border-border/60 bg-muted/50 text-muted-foreground @xs:grid" aria-hidden="true">
          <Icon icon={entry.kind === 'dictation' ? KeyboardGlyph : MicGlyph} size="xsm" color="inherit" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-2 gap-y-0.5 type-hint normal-case tracking-normal text-muted-foreground @sm:flex @sm:flex-wrap">
            <span className="font-medium">{kind}</span>
            {entry.appName && <span className="col-span-2 row-start-2 min-w-0 truncate" title={entry.appName}>{entry.appName}</span>}
            <time dateTime={new Date(entry.createdAt).toISOString()} title={formatHistoryDateTime(entry.createdAt)} className="col-start-2 row-start-1 shrink-0 tabular-nums">
              {time}
            </time>
          </span>
          <span className="mt-1.5 line-clamp-3 whitespace-pre-wrap wrap-anywhere type-prompt text-foreground" aria-hidden="true">{entry.text}</span>
          <span id={previewId} className="sr-only">{preview}</span>
        </span>
      </button>
      <div className="pointer-events-none relative z-10 flex items-center justify-end gap-1 self-start">
        <IconAction label={`Copy ${description}`} tooltip="Copy transcript" className="pointer-events-auto" icon={CopyGlyph} onClick={() => onCopy(entry)} />
        <IconAction
          label={`Delete ${description}`}
          tooltip="Delete transcript"
          className="pointer-events-auto"
          icon={ForgetGlyph}
          tone="danger"
          ariaHasPopup="dialog"
          onClick={(event) => {
            event.currentTarget.focus({ preventScroll: true });
            onDelete(entry, event.currentTarget);
          }}
        />
      </div>
    </li>
  );
}

export function VoiceHistoryList({ entries, ...actions }: RowActions & { entries: VoiceHistoryEntry[] }): React.JSX.Element {
  const positions = new Map(entries.map(({ id }, index) => [id, index + 1]));
  return (
    <div className="flex flex-col gap-5">
      {groupVoiceHistory(entries).map(({ day, label, entries: items }) => (
        <section key={day} aria-label={label}>
          <h2 className="mb-2 type-caption font-medium text-muted-foreground">{label}</h2>
          <ul className={listClass}>
            {items.map((entry) => <VoiceHistoryRow key={entry.id} entry={entry} position={positions.get(entry.id)!} {...actions} />)}
          </ul>
        </section>
      ))}
    </div>
  );
}

export function VoiceHistorySkeleton(): React.JSX.Element {
  return (
    <div role="status" className="space-y-2">
      <span className="sr-only">Loading voice history</span>
      <div aria-hidden="true" className="space-y-2">
        <SkeletonLine width={54} height={12} />
        <div className={listClass}>
          {[0, 1, 2].map((index) => (
            <div key={index} className="flex items-start gap-3 px-3 py-3 @sm:px-4">
              <SkeletonLine width={32} height={32} index={index} className="hidden shrink-0 @xs:block" />
              <div className="min-w-0 flex-1 space-y-2">
                <SkeletonLine width={96} height={10} index={index + 1} />
                <SkeletonLine width={index === 1 ? '70%' : '90%'} height={14} index={index + 2} />
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
