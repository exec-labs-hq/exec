import { useEffect, useMemo, useRef, useState } from 'react';

import { on } from '../../../platform/tauri/events.js';
import {
  onLessonEnd,
  onLessonStep,
  teachBegin,
  teachEnd,
  teachFade,
  teachPresent,
  teachStop,
} from '../../../platform/tauri/teach.js';
import { narrateLine, stopSpeaking } from '../../../platform/tauri/voice.js';
import type { TeachingPort } from '../../voice/public.js';
import { LessonPlayer, type LessonProgress, type PlayerPorts } from './lesson-player.js';

// Each port is called through, so importing this module never reads the platform functions.
const ports: PlayerPorts = {
  narrate: (id, text) => narrateLine(id, text),
  interrupt: () => {
    void stopSpeaking().catch(() => undefined);
  },
  onNarration: (handler) => {
    let stop: (() => void) | undefined;
    let removed = false;
    void on('voice:narration', ({ id, phase }) => handler(id, phase)).then((unlisten) => {
      if (removed) unlisten();
      else stop = unlisten;
    });
    return () => {
      removed = true;
      stop?.();
    };
  },
  present: (request) => teachPresent(request),
  fade: () => teachFade(),
  grant: (conversationId, owner) => teachBegin(conversationId, owner),
  stopped: (conversationId) => teachStop(conversationId),
  revoke: (conversationId) => teachEnd(conversationId),
  now: Date.now,
};

export interface LessonControls {
  /** What a spoken request needs to be taught, and to hold its reports while a lesson plays. */
  teaching: TeachingPort;
  /** The step being played and how many are known so far, or `null` when nothing is being taught. */
  progress: LessonProgress | null;
  /** The person stopped the lesson. */
  stop: () => void;
}

/**
 * The lesson player, joined to the app: steps arrive from the agent, speech comes from the voice, and
 * drawing goes to the overlay. A lesson also stops when the call ends or Escape is
 * pressed, and Escape is only taken while a lesson is playing, so it keeps its other meanings.
 */
export function useLessonPlayer(callLive: boolean): LessonControls {
  const [progress, setProgress] = useState<LessonProgress | null>(null);
  // One player for the life of the component, never replaced: it holds the lesson in progress.
  const holder = useRef<LessonPlayer | null>(null);
  holder.current ??= new LessonPlayer(ports, setProgress);
  const player = holder.current;

  useEffect(() => {
    let live = true;
    const stops: Array<() => void> = [];
    const keep = (stop: () => void): void => {
      if (live) stops.push(stop);
      else stop();
    };
    keep(player.connect());
    void onLessonStep((event) => player.step(event)).then(keep);
    void onLessonEnd((event) => player.lessonEnded(event)).then(keep);
    return () => {
      live = false;
      stops.forEach((stop) => stop());
      // Nothing is being taught yet when React only rehearses a teardown, so this is then a no-op.
      void player.dispose();
    };
  }, [player]);

  useEffect(() => {
    if (!callLive) void player.dispose();
  }, [callLive, player]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && player.active) void player.stop();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [player]);

  const teaching = useMemo<TeachingPort>(() => ({
    begin: (id, owner) => player.begin(id, owner),
    settled: (id) => player.settled(id),
    finish: (id) => player.finish(id),
    abort: (key) => player.abort(key),
  }), [player]);
  return { teaching, progress, stop: () => { void player.stop(); } };
}
