import { useEffect, useRef } from 'react';

import { getClerkAuthEpoch } from '../../../platform/tauri/auth.js';
import { onLessonKept, teachTakeLesson, type KeptLesson } from '../../../platform/tauri/teach.js';

const MAX_KEPT = 8;
type Taken = { lesson: KeptLesson | null; pending: Promise<void> | null };
const kept = new Map<string, Taken>();
let latestEpoch = -1;

/** Native epochs also fence responses that finish while no chat is mounted. */
function currentEpoch(epoch: number): boolean {
  if (epoch < latestEpoch) return false;
  if (epoch > latestEpoch) { latestEpoch = epoch; kept.clear(); }
  return true;
}

async function takeFor(conversationId: string, epoch: number): Promise<Taken | null> {
  if (!currentEpoch(epoch)) return null;
  let entry = kept.get(conversationId);
  if (!entry) {
    // Keep at most eight undelivered lessons or native takes, matching the teaching grant limit.
    if (kept.size >= MAX_KEPT) return null;
    entry = { lesson: null, pending: null };
    kept.set(conversationId, entry);
    const captured = entry;
    entry.pending = teachTakeLesson(conversationId).then(async (lesson) => {
      const now = await getClerkAuthEpoch();
      if (currentEpoch(now) && now === epoch && kept.get(conversationId) === captured) captured.lesson = lesson;
    }).catch(() => undefined).finally(() => {
      captured.pending = null;
      if (!captured.lesson && kept.get(conversationId) === captured) kept.delete(conversationId);
    });
  }
  await entry.pending;
  return entry;
}

/**
 * Opens the lesson kept for the chat on screen, once, retaining a consumed native response across chat
 * unmounts and StrictMode. With no chat on screen there is nothing to open.
 */
export function useKeptLesson(conversationId: string | null, open: (lesson: KeptLesson) => void): void {
  const latest = useRef(open);
  latest.current = open;
  useEffect(() => {
    if (conversationId === null) return undefined;
    const chat = conversationId;
    let live = true;
    let stop: (() => void) | undefined;
    const deliver = async (entry: Taken | null | undefined, epoch: number): Promise<void> => {
      const now = await getClerkAuthEpoch();
      if (!currentEpoch(now) || now !== epoch || !live || !entry?.lesson) return;
      const lesson = entry.lesson;
      entry.lesson = null;
      if (kept.get(chat) === entry) kept.delete(chat);
      latest.current(lesson);
    };
    const take = async (changed = false): Promise<void> => {
      const epoch = await getClerkAuthEpoch();
      if (!live || !currentEpoch(epoch)) return;
      // First deliver anything already consumed, then recheck native for the save that emitted this event.
      if (changed) {
        const previous = kept.get(chat);
        await previous?.pending;
        await deliver(previous, epoch);
        if (!live) return;
      }
      await deliver(await takeFor(chat, epoch), epoch);
    };
    void onLessonKept((event) => {
      if (event.conversationId === chat) void take(true).catch(() => undefined);
    }).then((unlisten) => {
      if (!live) { unlisten(); return; }
      stop = unlisten;
      void take().catch(() => undefined);
    }, () => undefined);
    return () => { live = false; stop?.(); };
  }, [conversationId]);
}
