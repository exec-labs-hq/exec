import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import type { Fps } from 'exec-video/model';
import { clampZoom } from '../model/zoom.js';

export interface UsePlayheadOptions {
  readonly fps: Fps;
  readonly durationF: number;
  readonly pxPerFrame: number;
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
  readonly stepFrames: (delta: number) => void;
  readonly setScrubbing: (next: boolean) => void;
  readonly syncFromPlayerSeconds: (seconds: number) => void;
}

export function usePlayhead({ fps, durationF, pxPerFrame, onPlayerSeek, onPlayerPlayChange }: UsePlayheadOptions): PlayheadControl {
  const [frame, setFrame] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [rate, setRate] = useState(1);
  const [scrubbing, setScrubbingState] = useState(false);
  const playheadRef = useRef<HTMLDivElement | null>(null);
  const frameRef = useRef(0);
  const exactFrameRef = useRef(0);
  const rateRef = useRef(1);
  const latest = useRef({ fps, durationF, pxPerFrame, onPlayerSeek, onPlayerPlayChange });
  latest.current = { fps, durationF, pxPerFrame, onPlayerSeek, onPlayerPlayChange };

  const applyTransform = useCallback((f: number) => {
    const el = playheadRef.current;
    if (!el) return;
    const x = Math.max(0, f) * clampZoom(latest.current.pxPerFrame);
    el.style.setProperty('--playhead-x', `${x}px`);
    el.style.transform = `translate3d(${x}px, 0, 0)`;
  }, []);

  useEffect(() => { applyTransform(exactFrameRef.current); }, [pxPerFrame, applyTransform]);

  const clampFrame = useCallback((candidate: number): number => {
    const maxF = Math.max(0, latest.current.durationF);
    if (!Number.isFinite(candidate) || candidate <= 0) return 0;
    return Math.min(maxF, Math.round(candidate));
  }, []);

  const seek = useCallback((nextFrame: number) => {
    const clamped = clampFrame(nextFrame);
    frameRef.current = clamped;
    exactFrameRef.current = clamped;
    applyTransform(clamped);
    setFrame(clamped);
    latest.current.onPlayerSeek?.(clamped);
  }, [applyTransform, clampFrame]);

  const pause = useCallback(() => {
    rateRef.current = 1;
    setRate(1);
    setPlaying((wasPlaying) => {
      if (wasPlaying) latest.current.onPlayerPlayChange?.(false, frameRef.current);
      return false;
    });
  }, []);

  const play = useCallback(() => {
    const maxF = Math.max(0, latest.current.durationF);
    if (maxF <= 0) return;
    rateRef.current = 1;
    setRate(1);
    if (frameRef.current >= maxF) {
      frameRef.current = 0;
      exactFrameRef.current = 0;
      applyTransform(0);
      setFrame(0);
    } else exactFrameRef.current = frameRef.current;
    setPlaying(true);
    latest.current.onPlayerPlayChange?.(true, frameRef.current);
  }, [applyTransform]);

  const togglePlay = useCallback(() => { if (playing) pause(); else play(); }, [playing, pause, play]);

  const shuttle = useCallback((direction: -1 | 0 | 1) => {
    if (direction === 0) { pause(); return; }
    const maxF = Math.max(0, latest.current.durationF);
    if (maxF <= 0) return;
    if (!playing || Math.sign(rateRef.current) !== direction) {
      rateRef.current = direction;
      setRate(direction);
      if (direction > 0 && frameRef.current >= maxF) { frameRef.current = 0; exactFrameRef.current = 0; }
      setPlaying(true);
      latest.current.onPlayerPlayChange?.(direction > 0, frameRef.current);
    } else {
      const nextRate = Math.max(-4, Math.min(4, rateRef.current * 2));
      rateRef.current = nextRate;
      setRate(nextRate);
    }
  }, [playing, pause]);

  const stepFrames = useCallback((delta: number) => { pause(); seek(frameRef.current + delta); }, [pause, seek]);
  const setScrubbing = useCallback((next: boolean) => { if (next) pause(); setScrubbingState(next); }, [pause]);

  const syncFromPlayerSeconds = useCallback((seconds: number) => {
    if (!Number.isFinite(seconds) || seconds < 0 || rateRef.current !== 1) return;
    const exact = Math.min(Math.max(0, latest.current.durationF), Math.max(0, seconds * latest.current.fps));
    exactFrameRef.current = exact;
    frameRef.current = Math.round(exact);
    applyTransform(exact);
  }, [applyTransform]);

  useEffect(() => {
    if (!playing && !scrubbing) return;
    let rafId: number | null = null;
    let lastNow = performance.now();
    let lastReadoutCommit = lastNow;
    const tick = (now: number) => {
      rafId = null;
      const { fps: curFps, durationF: maxF } = latest.current;
      if (playing) {
        const dtSec = Math.max(0, (now - lastNow) / 1000);
        lastNow = now;
        const nextExact = exactFrameRef.current + dtSec * curFps * rateRef.current;
        if ((rateRef.current > 0 && maxF > 0 && nextExact >= maxF) || (rateRef.current < 0 && nextExact <= 0)) {
          const boundary = rateRef.current < 0 ? 0 : maxF;
          exactFrameRef.current = boundary;
          frameRef.current = boundary;
          rateRef.current = 1;
          setRate(1);
          applyTransform(boundary);
          setFrame(boundary);
          setPlaying(false);
          latest.current.onPlayerPlayChange?.(false, boundary);
          return;
        }
        exactFrameRef.current = nextExact;
        frameRef.current = Math.round(nextExact);
        applyTransform(nextExact);
        if (now - lastReadoutCommit >= 66) { lastReadoutCommit = now; setFrame(frameRef.current); }
      } else applyTransform(exactFrameRef.current);
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      setFrame(frameRef.current);
    };
  }, [playing, scrubbing, applyTransform]);

  return { frame, playing, rate, scrubbing, playheadRef, play, pause, togglePlay, shuttle, seek, stepFrames, setScrubbing, syncFromPlayerSeconds };
}
