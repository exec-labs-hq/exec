import { useEffect, useRef, useState, type MutableRefObject, type UIEvent } from 'react';

import { nextTranscriptLiveTailState } from '../model/live-tail.js';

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

  const requestFrame = (callback: FrameRequestCallback): void => {
    const frame = window.requestAnimationFrame((time) => {
      framesRef.current.delete(frame);
      callback(time);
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
    autoScrollingRef.current = true;
    requestFrame(() => {
      if (scroller !== scrollRef.current) {
        autoScrollingRef.current = false;
        return;
      }
      scroller.scrollTo({ top: scroller.scrollHeight, behavior });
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
    const latest = nextTranscriptLiveTailState(
      atLatestRef.current,
      autoScrollingRef.current,
      event.currentTarget,
    );
    atLatestRef.current = latest;
    setIsAtLatest(latest);
  };

  useEffect(() => {
    markAtLatest();
  }, [conversationId]);

  useEffect(() => {
    if (atLatestRef.current && itemCount > 0) scrollToBottom();
  }, [itemCount]);

  useEffect(() => {
    if (atLatestRef.current && streamedLength > 0) scrollToBottom();
  }, [streamedLength]);

  useEffect(() => () => {
    for (const frame of framesRef.current) window.cancelAnimationFrame(frame);
    framesRef.current.clear();
    autoScrollingRef.current = false;
    queuedLiveTailFollowRef.current = false;
  }, []);

  return { scrollRef, isAtLatest, onScroll, scrollToBottom, markAtLatest };
}
