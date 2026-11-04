import { useCallback, useEffect, useState } from 'react';
import { clearPersonalFocus, peekPersonalFocus, resolveFocusWorker, subscribePersonalFocus } from '../model/personal-focus.js';
import type { PersonalContent } from '../model/personal-types.js';

/** The worker row to bring into view for this chat, once its content has loaded. */
export function usePersonalFocus(chatId: string | undefined, content: readonly PersonalContent[]) {
  const [tick, setTick] = useState(0);
  const [found, setFound] = useState<{ chatId: string; workerId: string } | null>(null);
  useEffect(() => subscribePersonalFocus(() => setTick((n) => n + 1)), []);
  useEffect(() => {
    const request = chatId ? peekPersonalFocus(chatId) : null;
    const worker = request ? resolveFocusWorker(content, request) : null;
    if (chatId && worker) setFound({ chatId, workerId: worker });
  }, [chatId, content, tick]);
  const done = useCallback(() => { clearPersonalFocus(); setFound(null); }, []);
  // A worker found for another chat is never handed to this one.
  return { workerId: chatId && found?.chatId === chatId ? found.workerId : null, done };
}
