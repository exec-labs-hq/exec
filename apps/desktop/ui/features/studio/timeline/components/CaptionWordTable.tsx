import { useState } from 'react';
import { ChevronLeft, ChevronRight, Merge, Split, Trash2 } from 'lucide-react';
import type { CaptionClip, CaptionWord } from 'exec-video/model';
import {
  deleteCaptionWord,
  mergeCaptionWords,
  nudgeCaptionWord,
  splitCaptionWord,
  updateCaptionWord,
} from 'exec-video/compile';
import type { TimelineEditOp } from '../../../../platform/tauri/studio/timeline.js';

export interface CaptionWordTableProps {
  readonly clip: CaptionClip;
  readonly onDispatchOps: (ops: readonly TimelineEditOp[]) => void;
}

function formatWordSec(ms: number): string {
  return `${(Math.max(0, ms) / 1000).toFixed(2)}s`;
}

export function CaptionWordTable({ clip, onDispatchOps }: CaptionWordTableProps) {
  const [draft, setDraft] = useState<{
    clipId: string;
    index: number;
    base: string;
    value: string;
  } | null>(null);

  const commitWords = (next: CaptionWord[]) => {
    onDispatchOps([{ op: 'set', id: clip.id, patch: { words: next } }]);
  };

  const iconBtn =
    'inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-compact-control text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-accent hover:text-foreground disabled:opacity-35';

  if (clip.words.length === 0) {
    return (
      <div className="rounded-sm border border-border bg-secondary/40 px-2.5 py-2 type-micro text-muted-foreground">
        No words in this caption clip.
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-1" role="list" aria-label="Caption words">
      {clip.words.map((word, index) => {
        const num = index + 1;
        const canSplit = word.text.trim().length >= 2;
        const canMerge = index < clip.words.length - 1;
        const inputValue =
          draft && draft.clipId === clip.id && draft.index === index && draft.base === word.text
            ? draft.value
            : word.text;
        return (
          <div
            key={`${clip.id}-${index}`}
            role="listitem"
            className="flex items-center gap-1 rounded-sm border border-border bg-control px-1.5 py-1 type-micro"
          >
            <span className="w-10 shrink-0 tabular-nums text-muted-foreground">
              {formatWordSec(word.ms)}
            </span>
            <input
              type="text"
              aria-label={`Word ${num} text`}
              value={inputValue}
              onBlur={() => setDraft(null)}
              onChange={(ev) => {
                const nextText = ev.currentTarget.value;
                setDraft({ clipId: clip.id, index, base: word.text, value: nextText });
                if (nextText.trim().length > 0 && nextText !== word.text) {
                  commitWords(updateCaptionWord(clip.words, index, { text: nextText }));
                }
              }}
              className="min-w-0 flex-1 rounded-compact-control border border-transparent bg-transparent px-1 py-0.5 text-foreground outline-none focus:border-border-strong"
            />
            <button
              type="button"
              aria-label={`Nudge word ${num} earlier`}
              onClick={() => commitWords(nudgeCaptionWord(clip.words, index, -50))}
              className={iconBtn}
            >
              <ChevronLeft size={10} />
            </button>
            <button
              type="button"
              aria-label={`Nudge word ${num} later`}
              onClick={() => commitWords(nudgeCaptionWord(clip.words, index, 50))}
              className={iconBtn}
            >
              <ChevronRight size={10} />
            </button>
            <button
              type="button"
              aria-label={`Split word ${num}`}
              disabled={!canSplit}
              onClick={() => commitWords(splitCaptionWord(clip.words, index))}
              className={iconBtn}
            >
              <Split size={10} />
            </button>
            <button
              type="button"
              aria-label={`Merge word ${num} with next`}
              disabled={!canMerge}
              onClick={() => commitWords(mergeCaptionWords(clip.words, index))}
              className={iconBtn}
            >
              <Merge size={10} />
            </button>
            <button
              type="button"
              aria-label={`Delete word ${num}`}
              onClick={() => commitWords(deleteCaptionWord(clip.words, index))}
              className={`${iconBtn} hover:text-destructive`}
            >
              <Trash2 size={10} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
