import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import type { Fps } from 'exec-video/model';
import { HEADER_COLUMN_WIDTH } from '../model/layout.js';
import { clampZoom } from '../model/zoom.js';

export interface UsePlayheadOptions {
  readonly fps: Fps;
  readonly durationF: number;
  readonly pxPerFrame: number;
  readonly initialFrame?: number;
  readonly playerReady?: boolean;
  readonly visible?: boolean;
  readonly scrollerRef?: RefObject<HTMLElement | null>;
  readonly onFrameChange?: (frame: number) => void;
  readonly onPlayerSeek?: (frame: number) => void;
  readonly onPlayerPlayChange?: (playing: boolean, frame: number) => void;
}

export interface PlayheadControl {
  readonly frame: number;
  readonly playing: boolean;
  readonly rate: number;
  readonly scrubbing: boolean;
  readonly playheadRef: RefObject<HTMLDivElement | null>;
  readonly play: () => void;
  readonly pause: () => void;
  readonly togglePlay: () => void;
  readonly shuttle: (direction: -1 | 0 | 1) => void;
  readonly seek: (nextFrame: number) => void;
  readonly applyRemote: (nextFrame: number, nextPlaying?: boolean) => void;
  readonly stepFrames: (delta: number) => void;
  readonly setScrubbing: (next: boolean) => void;
  readonly syncFromPlayerSeconds: (seconds: number) => void;
}

export function usePlayhead({
  fps, durationF, pxPerFrame, initialFrame = 0, playerReady = true, visible = true,
  scrollerRef, onFrameChange, onPlayerSeek, onPlayerPlayChange,
}: UsePlayheadOptions): PlayheadControl {
  const initF = Number.isFinite(initialFrame) && initialFrame > 0 ? Math.min(Math.max(0, durationF), Math.round(initialFrame)) : 0;
  const [frame, setFrame] = useState(initF);
  const [playing, setPlaying] = useState(false);
  const [rate, setRate] = useState(1);
  const [scrubbing, setScrubbingState] = useState(false);
  const playheadRef = useRef<HTMLDivElement | null>(null);
  const frameRef = useRef(initF), exactFrameRef = useRef(initF), rateRef = useRef(1);
  const playingRef = useRef(false), scrubbingRef = useRef(false);
  const autoFollowRef = useRef(true), lastAutoScrollRef = useRef<number | null>(null);
  const latest = useRef({ fps, durationF, pxPerFrame, playerReady, visible, scrollerRef, onFrameChange, onPlayerSeek, onPlayerPlayChange });
  latest.current = { fps, durationF, pxPerFrame, playerReady, visible, scrollerRef, onFrameChange, onPlayerSeek, onPlayerPlayChange };

  const applyTransform = useCallback((f: number, follow = false, reveal = false) => {
    const el = playheadRef.current;
    if (!el) return;
    const x = Math.max(0, f) * clampZoom(latest.current.pxPerFrame);
    const scroller = follow ? latest.current.scrollerRef?.current : null;
    if (scroller) {
      const timeWidth = scroller.clientWidth - HEADER_COLUMN_WIDTH;
      const curScroll = scroller.scrollLeft;
      if (!reveal && lastAutoScrollRef.current !== null && Math.abs(curScroll - lastAutoScrollRef.current) > 0.5) {
        lastAutoScrollRef.current = curScroll;
        const off = x - curScroll;
        if (timeWidth <= 0 || off < 0 || off >= timeWidth - 8) autoFollowRef.current = false;
      } else if (timeWidth > 0) {
        const off = x - curScroll;
        if (!reveal && !autoFollowRef.current && off >= 0 && off < timeWidth - 8) autoFollowRef.current = true;
        const shouldTurn = reveal ? off < 0 || off >= timeWidth - 8 : autoFollowRef.current && (rateRef.current >= 0 ? off >= timeWidth - 8 : off < 0);
        if (shouldTurn) scroller.scrollLeft = Math.min(Math.max(0, scroller.scrollWidth - scroller.clientWidth), Math.max(0, x - timeWidth / 3));
        lastAutoScrollRef.current = scroller.scrollLeft;
      }
    }
    el.style.setProperty('--playhead-x', `${x}px`);
    el.style.transform = `translate3d(${x}px, 0, 0)`;
  }, []);

  useEffect(() => { applyTransform(exactFrameRef.current); }, [pxPerFrame, applyTransform]);

  const clampFrame = useCallback((candidate: number): number => {
    const maxF = Math.max(0, latest.current.durationF);
    return !Number.isFinite(candidate) || candidate <= 0 ? 0 : Math.min(maxF, Math.round(candidate));
  }, []);

  const commitFrame = useCallback((clamped: number) => {
    frameRef.current = clamped; exactFrameRef.current = clamped;
    applyTransform(clamped); setFrame(clamped); latest.current.onFrameChange?.(clamped);
  }, [applyTransform]);

  useEffect(() => {
    const maxF = Math.max(0, durationF);
    if (exactFrameRef.current <= maxF && frameRef.current <= maxF) return;
    commitFrame(maxF);
    if (playingRef.current && maxF === 0) { playingRef.current = false; setPlaying(false); }
  }, [durationF, commitFrame]);

  const seek = useCallback((nextFrame: number) => {
    autoFollowRef.current = true; lastAutoScrollRef.current = null;
    const clamped = clampFrame(nextFrame);
    commitFrame(clamped);
    latest.current.onPlayerSeek?.(clamped);
  }, [clampFrame, commitFrame]);

  const applyRemote = useCallback((nextFrame: number, nextPlaying?: boolean) => {
    commitFrame(clampFrame(nextFrame));
    if (nextPlaying !== undefined) {
      const canPlay = nextPlaying && Math.max(0, latest.current.durationF) > 0;
      rateRef.current = 1; setRate(1); playingRef.current = canPlay; setPlaying(canPlay);
    }
  }, [clampFrame, commitFrame]);

  const pause = useCallback(() => {
    rateRef.current = 1; setRate(1); playingRef.current = false;
    setPlaying((wasPlaying) => { if (wasPlaying) latest.current.onPlayerPlayChange?.(false, frameRef.current); return false; });
  }, []);

  const play = useCallback(() => {
    const maxF = Math.max(0, latest.current.durationF);
    if (maxF <= 0) return;
    rateRef.current = 1; setRate(1); autoFollowRef.current = true;
    if (frameRef.current >= maxF) { frameRef.current = 0; exactFrameRef.current = 0; setFrame(0); }
    else exactFrameRef.current = frameRef.current;
    applyTransform(exactFrameRef.current, true, true);
    playingRef.current = true; setPlaying(true);
    latest.current.onFrameChange?.(frameRef.current);
    latest.current.onPlayerPlayChange?.(true, frameRef.current);
  }, [applyTransform]);

  const togglePlay = useCallback(() => { if (playing) pause(); else play(); }, [playing, pause, play]);

  const shuttle = useCallback((direction: -1 | 0 | 1) => {
    if (direction === 0) { pause(); return; }
    const maxF = Math.max(0, latest.current.durationF);
    if (maxF <= 0) return;
    if (!playing || Math.sign(rateRef.current) !== direction) {
      rateRef.current = direction; setRate(direction);
      if (direction > 0 && frameRef.current >= maxF) { frameRef.current = 0; exactFrameRef.current = 0; }
      playingRef.current = true; setPlaying(true);
      latest.current.onPlayerPlayChange?.(direction > 0, frameRef.current);
    } else {
      const nextRate = Math.max(-4, Math.min(4, rateRef.current * 2));
      rateRef.current = nextRate; setRate(nextRate);
    }
  }, [playing, pause]);

  const stepFrames = useCallback((delta: number) => { pause(); seek(frameRef.current + delta); }, [pause, seek]);
  const setScrubbing = useCallback((next: boolean) => { if (next) pause(); scrubbingRef.current = next; setScrubbingState(next); }, [pause]);

  const syncFromPlayerSeconds = useCallback((seconds: number) => {
    if (!playingRef.current || scrubbingRef.current || !Number.isFinite(seconds) || seconds < 0 || rateRef.current !== 1) return;
    const exact = Math.min(Math.max(0, latest.current.durationF), Math.max(0, seconds * latest.current.fps));
    exactFrameRef.current = exact; frameRef.current = Math.round(exact); applyTransform(exact);
  }, [applyTransform]);

  useEffect(() => {
    if ((!playing || !playerReady || !visible) && !scrubbing) return;
    let rafId: number | null = null;
    let lastNow = performance.now(), lastReadoutCommit = lastNow;
    const tick = (now: number) => {
      rafId = null;
      const { fps: curFps, durationF: maxF } = latest.current;
      if (playing) {
        const dtSec = Math.max(0, (now - lastNow) / 1000);
        lastNow = now;
        const nextExact = exactFrameRef.current + dtSec * curFps * rateRef.current;
        if ((rateRef.current > 0 && maxF > 0 && nextExact >= maxF) || (rateRef.current < 0 && nextExact <= 0)) {
          const boundary = rateRef.current < 0 ? 0 : maxF;
          rateRef.current = 1; setRate(1); playingRef.current = false; setPlaying(false);
          exactFrameRef.current = boundary; frameRef.current = boundary;
          applyTransform(boundary, true); setFrame(boundary);
          latest.current.onFrameChange?.(boundary);
          latest.current.onPlayerPlayChange?.(false, boundary);
          return;
        }
        exactFrameRef.current = nextExact; frameRef.current = Math.round(nextExact);
        applyTransform(nextExact, true);
        if (now - lastReadoutCommit >= 66) { lastReadoutCommit = now; setFrame(frameRef.current); latest.current.onFrameChange?.(frameRef.current); }
      } else applyTransform(exactFrameRef.current);
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      setFrame(frameRef.current); latest.current.onFrameChange?.(frameRef.current);
    };
  }, [playing, scrubbing, playerReady, visible, applyTransform]);

  return { frame, playing, rate, scrubbing, playheadRef, play, pause, togglePlay, shuttle, seek, applyRemote, stepFrames, setScrubbing, syncFromPlayerSeconds };
}
