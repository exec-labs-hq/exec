import { useEffect, useRef, useState, type MutableRefObject, type UIEvent } from 'react';

import { isScrolledToBottom, nextTranscriptLiveTailState } from '../model/live-tail.js';

interface TranscriptLiveTailOptions {
  conversationId: string;
  atLatestRef: MutableRefObject<boolean>;
  itemCount: number;
  streamedLength: number;
}

interface TranscriptLiveTail {
  scrollRef: MutableRefObject<HTMLDivElement | null>;
  isAtLatest: boolean;
  onScroll: (event: UIEvent<HTMLDivElement>) => void;
  scrollToBottom: (behavior?: ScrollBehavior) => void;
  markAtLatest: () => void;
}

/** Owns the distinction between reader scroll-away and programmatic tail follow. */
export function useTranscriptLiveTail({
  conversationId,
  atLatestRef,
  itemCount,
  streamedLength,
}: TranscriptLiveTailOptions): TranscriptLiveTail {
  const [isAtLatest, setIsAtLatest] = useState(true);
  const scrollRef = useRef<HTMLDivElement>(null);
  const autoScrollingRef = useRef(false);
  const queuedLiveTailFollowRef = useRef(false);
  const framesRef = useRef(new Set<number>());
  const followGenerationRef = useRef(0);
  const previousScrollTopRef = useRef<number | null>(null);

  const cancelFollow = (): void => {
    followGenerationRef.current += 1;
    for (const frame of framesRef.current) window.cancelAnimationFrame(frame);
    framesRef.current.clear();
    autoScrollingRef.current = false;
    queuedLiveTailFollowRef.current = false;
  };

  const requestFrame = (callback: FrameRequestCallback): void => {
    const generation = followGenerationRef.current;
    const frame = window.requestAnimationFrame((time) => {
      framesRef.current.delete(frame);
      if (generation === followGenerationRef.current) callback(time);
    });
    framesRef.current.add(frame);
  };

  const markAtLatest = (): void => {
    atLatestRef.current = true;
    setIsAtLatest(true);
  };

  const scrollToBottom = (behavior: ScrollBehavior = 'instant'): void => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    if (autoScrollingRef.current) {
      queuedLiveTailFollowRef.current = true;
      return;
    }
    previousScrollTopRef.current = scroller.scrollTop;
    autoScrollingRef.current = true;
    requestFrame(() => {
      if (scroller !== scrollRef.current) {
        autoScrollingRef.current = false;
        return;
      }
      scroller.scrollTo({ top: scroller.scrollHeight, behavior });
      previousScrollTopRef.current = scroller.scrollTop;
      requestFrame(() => {
        if (scroller !== scrollRef.current) {
          autoScrollingRef.current = false;
          return;
        }
        autoScrollingRef.current = false;
        if (queuedLiveTailFollowRef.current) {
          queuedLiveTailFollowRef.current = false;
          scrollToBottom(behavior);
          return;
        }
        const latest = nextTranscriptLiveTailState(atLatestRef.current, false, scroller);
        atLatestRef.current = latest;
        setIsAtLatest(latest);
      });
    });
  };

  const onScroll = (event: UIEvent<HTMLDivElement>): void => {
    const scroller = event.currentTarget;
    const previousTop = previousScrollTopRef.current;
    // Content shrink can clamp scrollTop without reader input. Only movement
    // above that clamped position pauses following.
    const clampedPreviousTop = previousTop === null ? scroller.scrollTop
      : Math.min(previousTop, Math.max(0, scroller.scrollHeight - scroller.clientHeight));
    const movedUp = scroller.scrollTop < clampedPreviousTop;
    const movedDown = scroller.scrollTop > clampedPreviousTop;
    previousScrollTopRef.current = scroller.scrollTop;
    if (movedUp) cancelFollow();
    // Inertial and stationary events near the bottom must not undo a pause.
    // Downward movement back into the threshold or an explicit jump resumes it.
    // Showing the very end always follows: content that shrinks under a paused
    // reader clamps scrollTop to the bottom with no movement to detect.
    const latest = isScrolledToBottom(scroller) || (!movedUp && (atLatestRef.current || movedDown) && nextTranscriptLiveTailState(
      atLatestRef.current,
      autoScrollingRef.current,
      scroller,
    ));
    atLatestRef.current = latest;
    setIsAtLatest(latest);
  };

  useEffect(() => {
    previousScrollTopRef.current = null;
    markAtLatest();
    return cancelFollow;
  }, [conversationId]);

  useEffect(() => {
    if (atLatestRef.current && itemCount > 0) scrollToBottom();
  }, [itemCount]);

  useEffect(() => {
    if (atLatestRef.current && streamedLength > 0) scrollToBottom();
  }, [streamedLength]);

  return { scrollRef, isAtLatest, onScroll, scrollToBottom, markAtLatest };
}
