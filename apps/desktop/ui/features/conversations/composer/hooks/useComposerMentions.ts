import { useEffect, useMemo, useState, type KeyboardEvent, type RefObject } from 'react';

import { MENTION_ROWS, type ComposerMentionOption, type ComposerMentionSource } from '../model/composer-ports.js';
import { insertMention, mentionTokenAt } from '../model/mention-token.js';

export interface ComposerMentionPaletteState {
  options: readonly ComposerMentionOption[];
  truncated: boolean;
  index: number;
  onIndexChange: (index: number) => void;
  onSelect: (option: ComposerMentionOption) => void;
}

/** Owns the `@` palette: trigger, keyboard, and replacing the token once the source accepts the option. */
export function useComposerMentions({ source, enabled, text, setText, inputRef }: {
  source: ComposerMentionSource | null | undefined;
  enabled: boolean;
  text: string;
  setText: (text: string) => void;
  inputRef: RefObject<HTMLTextAreaElement | null>;
}): { palette: ComposerMentionPaletteState | null; handleKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => boolean } {
  const [index, setIndex] = useState(0);
  const [dismissedFor, setDismissedFor] = useState<string | null>(null);
  const input = inputRef.current;
  // The DOM caret is authoritative once it mirrors the draft; before that the draft end is the caret.
  const caret = input && input.value === text ? input.selectionStart : text.length;
  const token = source && enabled && dismissedFor !== text ? mentionTokenAt(text, caret) : null;
  const query = token?.query ?? null;
  const result = useMemo(() => (source && query !== null ? source.search(query, MENTION_ROWS) : null), [source, query]);
  useEffect(() => { setIndex(0); }, [query]);
  const options = result?.options.slice(0, MENTION_ROWS) ?? [];
  const open = token !== null && result !== null;

  const select = (option: ComposerMentionOption): void => {
    if (!source || !token || !source.onSelect(option.id)) return;
    const next = insertMention(text, token, option.label);
    setText(next.text);
    requestAnimationFrame(() => {
      const el = inputRef.current;
      if (el) { el.focus(); el.setSelectionRange(next.caret, next.caret); }
    });
  };
  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (!open || (options.length === 0 && event.key !== 'Escape')) return false;
    if (event.key === 'ArrowDown') { event.preventDefault(); setIndex((value) => Math.min(value + 1, options.length - 1)); return true; }
    if (event.key === 'ArrowUp') { event.preventDefault(); setIndex((value) => Math.max(value - 1, 0)); return true; }
    if (event.key === 'Escape') { event.preventDefault(); setDismissedFor(text); return true; }
    if ((event.key === 'Enter' || event.key === 'Tab') && !event.nativeEvent.isComposing) {
      event.preventDefault();
      const option = options[Math.min(index, options.length - 1)];
      if (option) select(option);
      return true;
    }
    return false;
  };
  return {
    palette: open ? { options, truncated: result.truncated, index, onIndexChange: setIndex, onSelect: select } : null,
    handleKeyDown,
  };
}
