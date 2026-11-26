/**
 * Licensed under the Apache License, Version 2.0 (the "License");
 * adapted from @hyperframes/studio@0.9.46:
 * - packages/studio/src/captions/parser.ts (`buildCaptionModel` word-per-group phrase chunking)
 * - packages/studio/src/captions/store.ts (pure split, merge, and timing edit semantics)
 */

import type { CaptionWord } from '../model/types.js';

export interface IndexedCaptionWord extends CaptionWord {
  index: number;
}

export interface CaptionLineGroup {
  index: number;
  startMs: number;
  endMs: number;
  words: IndexedCaptionWord[];
}

export interface CaptionGroupOptions {
  maxWordsPerLine?: number;
  maxCharsPerLine?: number;
  pauseBreakMs?: number;
  breakOnSentenceEnd?: boolean;
}

const DEFAULT_WORDS_PER_LINE = 5;
const DEFAULT_CHARS_PER_LINE = 36;
const DEFAULT_PAUSE_BREAK_MS = 500;
const SENTENCE_END_RE = /[.!?]["')\]]*$/u;

export function groupCaptionWords(
  words: readonly CaptionWord[],
  options: CaptionGroupOptions = {},
): CaptionLineGroup[] {
  if (words.length === 0) return [];
  const maxWords = Math.max(1, Math.floor(options.maxWordsPerLine ?? DEFAULT_WORDS_PER_LINE));
  const maxChars = Math.max(4, Math.floor(options.maxCharsPerLine ?? DEFAULT_CHARS_PER_LINE));
  const pauseBreakMs = Math.max(0, options.pauseBreakMs ?? DEFAULT_PAUSE_BREAK_MS);
  const breakOnSentenceEnd = options.breakOnSentenceEnd !== false;

  const groups: CaptionLineGroup[] = [];
  let current: IndexedCaptionWord[] = [];
  let currentChars = 0;

  const flush = (): void => {
    if (current.length === 0) return;
    let startMs = current[0]!.ms;
    let endMs = startMs + Math.max(1, current[0]!.dur);
    for (let i = 1; i < current.length; i++) {
      const w = current[i]!;
      if (w.ms < startMs) startMs = w.ms;
      const wEnd = w.ms + Math.max(1, w.dur);
      if (wEnd > endMs) endMs = wEnd;
    }
    groups.push({ index: groups.length, startMs, endMs, words: current });
    current = [];
    currentChars = 0;
  };

  for (let i = 0; i < words.length; i++) {
    const raw = words[i]!;
    const item: IndexedCaptionWord = {
      ms: Math.max(0, Math.round(raw.ms)),
      dur: Math.max(1, Math.round(raw.dur)),
      text: raw.text,
      index: i,
    };
    const wordLen = Math.max(1, item.text.trim().length);

    if (current.length > 0) {
      const prev = current[current.length - 1]!;
      const prevEnd = prev.ms + prev.dur;
      const gapMs = item.ms - prevEnd;
      const hitWordCap = current.length >= maxWords;
      const hitCharCap = currentChars + 1 + wordLen > maxChars;
      const hitPause = gapMs >= pauseBreakMs;
      const hitSentence = breakOnSentenceEnd && SENTENCE_END_RE.test(prev.text.trim());
      if (hitWordCap || hitCharCap || hitPause || hitSentence) {
        flush();
      }
    }

    currentChars += (current.length > 0 ? 1 : 0) + wordLen;
    current.push(item);
  }
  flush();
  return groups;
}

export function mergeCaptionWords(
  words: readonly CaptionWord[],
  index: number,
): CaptionWord[] {
  const copy = words.map((w) => ({ ...w }));
  if (!Number.isInteger(index) || index < 0 || index >= copy.length - 1) {
    return copy;
  }
  const a = copy[index]!;
  const b = copy[index + 1]!;
  const startMs = Math.max(0, Math.min(a.ms, b.ms));
  const endMs = Math.max(a.ms + Math.max(1, a.dur), b.ms + Math.max(1, b.dur));
  const aText = a.text.trim();
  const bText = b.text.trim();
  const mergedText = aText && bText ? `${aText} ${bText}` : aText || bText;
  const merged: CaptionWord = {
    ms: Math.round(startMs),
    dur: Math.max(1, Math.round(endMs - startMs)),
    text: mergedText,
  };
  copy.splice(index, 2, merged);
  return copy;
}

export function splitCaptionWord(
  words: readonly CaptionWord[],
  index: number,
  splitAtChar?: number,
): CaptionWord[] {
  const copy = words.map((w) => ({ ...w }));
  if (!Number.isInteger(index) || index < 0 || index >= copy.length) {
    return copy;
  }
  const target = copy[index]!;
  const trimmed = target.text.trim();
  if (trimmed.length < 2) return copy;

  let leftText: string;
  let rightText: string;
  if (splitAtChar !== undefined) {
    const cut = Math.floor(splitAtChar);
    if (cut <= 0 || cut >= target.text.length) return copy;
    leftText = target.text.slice(0, cut).trim();
    rightText = target.text.slice(cut).trim();
  } else {
    const tokens = trimmed.split(/\s+/u);
    if (tokens.length >= 2) {
      const midToken = Math.ceil(tokens.length / 2);
      leftText = tokens.slice(0, midToken).join(' ');
      rightText = tokens.slice(midToken).join(' ');
    } else {
      const midChar = Math.floor(trimmed.length / 2);
      leftText = trimmed.slice(0, midChar);
      rightText = trimmed.slice(midChar);
    }
  }
  if (!leftText || !rightText) return copy;

  const totalChars = leftText.length + rightText.length;
  const baseMs = Math.max(0, Math.round(target.ms));
  const totalDur = Math.max(1, Math.round(target.dur));
  let durA = 1;
  let durB = 1;
  if (totalDur >= 2) {
    durA = Math.max(1, Math.min(totalDur - 1, Math.round((totalDur * leftText.length) / totalChars)));
    durB = Math.max(1, totalDur - durA);
  }
  copy.splice(
    index,
    1,
    { ms: baseMs, dur: durA, text: leftText },
    { ms: baseMs + durA, dur: durB, text: rightText },
  );
  return copy;
}

export function deleteCaptionWord(
  words: readonly CaptionWord[],
  index: number,
): CaptionWord[] {
  if (!Number.isInteger(index) || index < 0 || index >= words.length) {
    return words.map((w) => ({ ...w }));
  }
  return words.filter((_, i) => i !== index).map((w) => ({ ...w }));
}

export function nudgeCaptionWord(
  words: readonly CaptionWord[],
  index: number,
  deltaMs: number,
  maxEndMs?: number,
): CaptionWord[] {
  const copy = words.map((w) => ({ ...w }));
  if (!Number.isInteger(index) || index < 0 || index >= copy.length || !Number.isFinite(deltaMs)) {
    return copy;
  }
  const target = copy[index]!;
  const dur = Math.max(1, Math.round(target.dur));
  let nextMs = Math.max(0, Math.round(target.ms + deltaMs));
  if (maxEndMs !== undefined && Number.isFinite(maxEndMs)) {
    nextMs = Math.min(nextMs, Math.max(0, Math.round(maxEndMs) - dur));
  }
  copy[index] = { ...target, ms: nextMs, dur };
  return copy;
}

export function updateCaptionWord(
  words: readonly CaptionWord[],
  index: number,
  patch: Partial<CaptionWord>,
): CaptionWord[] {
  const copy = words.map((w) => ({ ...w }));
  if (!Number.isInteger(index) || index < 0 || index >= copy.length) {
    return copy;
  }
  const cur = copy[index]!;
  copy[index] = {
    ms: patch.ms !== undefined && Number.isFinite(patch.ms) ? Math.max(0, Math.round(patch.ms)) : cur.ms,
    dur: patch.dur !== undefined && Number.isFinite(patch.dur) ? Math.max(1, Math.round(patch.dur)) : cur.dur,
    text: typeof patch.text === 'string' ? patch.text : cur.text,
  };
  return copy;
}
