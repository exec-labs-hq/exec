import { useEffect, useState } from 'react';

import { dictationView, onDictationView, type DictationView } from '../../../platform/tauri/dictation.js';

const HIDDEN: DictationView = { pill: null };

/**
 * What the dictation pill should show, from the shell. It owns no state of its own.
 * Listen first, then ask once: any event is newer than the answer, so once one has arrived the
 * answer is dropped and can neither roll the pill back nor bring a finished one back.
 */
export function useDictationView(): DictationView {
  const [view, setView] = useState<DictationView>(HIDDEN);
  useEffect(() => {
    let current = true;
    let heardEvent = false;
    let unlisten: (() => void) | undefined;
    void (async () => {
      const stop = await onDictationView((next) => {
        if (!current) return;
        heardEvent = true;
        setView(next);
      });
      if (!current) {
        stop();
        return;
      }
      unlisten = stop;
      const initial = await dictationView().catch(() => HIDDEN);
      if (current && !heardEvent) setView(initial);
    })();
    return () => {
      current = false;
      unlisten?.();
    };
  }, []);
  return view;
}
