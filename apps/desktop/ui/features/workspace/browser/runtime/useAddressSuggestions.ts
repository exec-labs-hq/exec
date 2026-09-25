import { useCallback, useEffect, useRef, useState } from 'react';

import { browserHistorySuggest, type BrowserHistoryEntry } from '../../../../platform/tauri/browser-data.js';

const SUGGEST_DELAY_MS = 80;

/**
 * History suggestions for what is being typed in the address bar.
 *
 * Asks only while `active` (the field is focused and edited), after a short
 * pause, and drops any answer that arrives after newer typing, so the list
 * always matches the current text. Arrow keys move `highlighted`.
 */
export function useAddressSuggestions(text: string, active: boolean) {
  const [items, setItems] = useState<BrowserHistoryEntry[]>([]);
  const [highlighted, setHighlighted] = useState(-1);
  const sequence = useRef(0);

  useEffect(() => {
    const current = ++sequence.current;
    setHighlighted(-1);
    if (!active || !text.trim()) {
      setItems([]);
      return;
    }
    const timer = setTimeout(() => {
      void browserHistorySuggest(text)
        .then((next) => { if (current === sequence.current) setItems(next); })
        .catch(() => { if (current === sequence.current) setItems([]); });
    }, SUGGEST_DELAY_MS);
    return () => clearTimeout(timer);
  }, [text, active]);

  const move = useCallback((step: 1 | -1): void => {
    setHighlighted((index) => {
      if (items.length === 0) return -1;
      const next = index + step;
      if (next < -1) return items.length - 1;
      return next >= items.length ? -1 : next;
    });
  }, [items.length]);

  const dismiss = useCallback((): void => {
    sequence.current += 1;
    setItems([]);
    setHighlighted(-1);
  }, []);

  return {
    items,
    highlighted,
    highlightedUrl: items[highlighted]?.url ?? null,
    move,
    dismiss,
  };
}
