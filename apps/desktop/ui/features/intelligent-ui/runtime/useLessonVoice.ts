import { useEffect, useMemo, useSyncExternalStore } from 'react';

import { on } from '../../../platform/tauri/events.js';
import { narrateLine, stopSpeaking } from '../../../platform/tauri/voice.js';
import { lessonVoice } from './lesson-voice.js';

/**
 * Joins lesson narration to the app: the voice speaks each scene's sentence, and the call ending,
 * the pill's stop button or Escape stops it. Escape is taken only while a lesson is being spoken, so
 * it keeps its other meanings. `teaching` is what a spoken request needs; `progress` and `stop`
 * are for the call pill.
 */
export function useLessonVoice(callLive: boolean) {
  useEffect(() => {
    const detach = lessonVoice.attach({
      narrate: (id, text) => narrateLine(id, text),
      interrupt: () => { void stopSpeaking().catch(() => undefined); },
    });
    let live = true;
    let unlisten: (() => void) | undefined;
    void on('voice:narration', ({ id, phase }) => lessonVoice.hear(id, phase)).then((stop) => {
      if (live) unlisten = stop;
      else stop();
    });
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && lessonVoice.active) lessonVoice.stopAll();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      live = false;
      unlisten?.();
      window.removeEventListener('keydown', onKey);
      detach();
    };
  }, []);

  useEffect(() => {
    if (!callLive) lessonVoice.stopAll(false);
  }, [callLive]);

  const progress = useSyncExternalStore(lessonVoice.subscribe, lessonVoice.getProgress);
  const teaching = useMemo(() => ({
    begin: (id: string) => lessonVoice.begin(id),
    settled: (id: string) => lessonVoice.settled(id),
    finish: (id: string) => lessonVoice.finish(id),
  }), []);
  return { teaching, progress, stop: () => lessonVoice.stopAll() };
}
