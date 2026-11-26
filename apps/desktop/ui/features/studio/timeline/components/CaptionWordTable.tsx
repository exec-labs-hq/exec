import { useCallback, useEffect, useRef, useState } from 'react';
import type { CaptionClip, CaptionWord } from 'exec-video/model';
import { deleteCaptionWord, mergeCaptionWords, nudgeCaptionWord, splitCaptionWord, updateCaptionWord } from 'exec-video/compile';
import { IconAction } from '../../../../components/IconAction.js';
import {
  ChevronLeftGlyph,
  ChevronRightGlyph,
  ForgetGlyph,
  MergeWordGlyph,
  SplitWordGlyph,
} from '../../../../components/icons/index.js';
import type { TimelineEditOp } from '../../../../platform/tauri/studio/timeline.js';
import { registerPendingInspectorEdit } from '../runtime/pending-inspector-edits.js';

export interface CaptionWordTableProps {
  readonly clip: CaptionClip;
  readonly onDispatchOps: (ops: readonly TimelineEditOp[]) => void;
}

const WORD_EDIT_DEBOUNCE_MS = 200;

export function CaptionWordTable({ clip, onDispatchOps }: CaptionWordTableProps) {
  const [draft, setDraft] = useState<{ clipId: string; index: number; value: string } | null>(null);
  const latestRef = useRef({ clip, onDispatchOps });
  latestRef.current = { clip, onDispatchOps };
  const pendingRef = useRef<{ clipId: string; index: number; value: string } | null>(null);
  const timerRef = useRef<number | null>(null);

  const flushPending = useCallback(() => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = null;
    const pending = pendingRef.current;
    if (!pending) return;
    pendingRef.current = null;
    const { clip: curClip, onDispatchOps: dispatch } = latestRef.current;
    if (pending.clipId !== curClip.id || pending.index >= curClip.words.length) return;
    const curWord = curClip.words[pending.index];
    if (curWord && pending.value.trim().length > 0 && pending.value !== curWord.text) {
      dispatch([{ op: 'set', id: curClip.id, patch: { words: updateCaptionWord(curClip.words, pending.index, { text: pending.value }) } }]);
    }
  }, []);

  const cancelPending = useCallback(() => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = null;
    pendingRef.current = null;
    setDraft(null);
  }, []);

  useEffect(() => registerPendingInspectorEdit({ flush: flushPending, cancel: cancelPending }), [flushPending, cancelPending]);
  useEffect(() => () => { flushPending(); }, [clip.id, flushPending]);
  useEffect(() => {
    if (!draft || typeof window === 'undefined') return;
    window.addEventListener('beforeunload', flushPending);
    return () => window.removeEventListener('beforeunload', flushPending);
  }, [draft, flushPending]);

  const commitWords = (next: CaptionWord[]) => {
    onDispatchOps([{ op: 'set', id: clip.id, patch: { words: next } }]);
  };

  if (clip.words.length === 0) {
    return (
      <div className="rounded-card border border-dashed border-border bg-card/30 px-3 py-2.5 type-micro text-muted-foreground">
        No words in this caption clip.
      </div>
    );
  }

  return (
    <div
      role="list"
      aria-label="Caption words"
      className="overflow-hidden rounded-card border border-border bg-card/60 shadow-inset-hairline divide-rows"
    >
      {clip.words.map((word, index) => {
        const num = index + 1;
        const canSplit = word.text.trim().length >= 2;
        const canMerge = index < clip.words.length - 1;
        const activeDraft = draft && draft.clipId === clip.id && draft.index === index ? draft : null;
        const inputValue = activeDraft ? activeDraft.value : word.text;
        return (
          <div key={`${clip.id}-${index}`} role="listitem" className="flex flex-col gap-1 px-2.5 py-1.5">
            <div className="flex items-center gap-2">
              <span className="w-10 shrink-0 type-micro text-muted-foreground tabular-nums">{`${(Math.max(0, word.ms) / 1000).toFixed(2)}s`}</span>
              <input
                type="text"
                aria-label={`Word ${num} text`}
                value={inputValue}
                onBlur={() => { flushPending(); setDraft(null); }}
                onKeyDown={(ev) => {
                  if (ev.key === 'Enter') { flushPending(); ev.currentTarget.blur(); }
                  else if (ev.key === 'Escape') { ev.stopPropagation(); cancelPending(); }
                }}
                onChange={(ev) => {
                  const nextText = ev.currentTarget.value;
                  setDraft({ clipId: clip.id, index, value: nextText });
                  pendingRef.current = { clipId: clip.id, index, value: nextText };
                  if (timerRef.current !== null) window.clearTimeout(timerRef.current);
                  if (ev.nativeEvent.type === 'change') {
                    flushPending();
                  } else {
                    timerRef.current = window.setTimeout(flushPending, WORD_EDIT_DEBOUNCE_MS);
                  }
                }}
                className="h-6 min-w-0 flex-1 rounded-compact-control border border-border/60 bg-background/40 px-2 type-caption text-foreground transition-colors duration-(--duration-fast) outline-none hover:border-border-strong focus:border-primary focus-visible:ring-1 focus-visible:ring-ring"
              />
            </div>
            <div className="flex items-center justify-end gap-0.5">
              <IconAction size="compact" label={`Nudge word ${num} earlier`} icon={ChevronLeftGlyph}
                onClick={() => { flushPending(); commitWords(nudgeCaptionWord(latestRef.current.clip.words, index, -50)); }} />
              <IconAction size="compact" label={`Nudge word ${num} later`} icon={ChevronRightGlyph}
                onClick={() => { flushPending(); commitWords(nudgeCaptionWord(latestRef.current.clip.words, index, 50)); }} />
              <IconAction size="compact" label={`Split word ${num}`} icon={SplitWordGlyph} disabled={!canSplit}
                onClick={() => { flushPending(); commitWords(splitCaptionWord(latestRef.current.clip.words, index)); }} />
              <IconAction size="compact" label={`Merge word ${num} with next`} icon={MergeWordGlyph} disabled={!canMerge}
                onClick={() => { flushPending(); commitWords(mergeCaptionWords(latestRef.current.clip.words, index)); }} />
              <IconAction size="compact" tone="danger" label={`Delete word ${num}`} icon={ForgetGlyph}
                onClick={() => { cancelPending(); commitWords(deleteCaptionWord(clip.words, index)); }} />
            </div>
          </div>
        );
      })}
    </div>
  );
}
