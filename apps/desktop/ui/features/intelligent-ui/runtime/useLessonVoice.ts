import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';

import { on } from '../../../platform/tauri/events.js';
import { screenGrantBegin, screenGrantEnd } from '../../../platform/tauri/screen-grant.js';
import { narrateLine, stopSpeaking } from '../../../platform/tauri/voice.js';
import { lessonVoice } from './lesson-voice.js';

/**
 * Joins lesson narration to the app: the voice speaks each scene's sentence, and the call ending,
 * the pill's stop button or Escape stops it. Escape is taken only while a lesson is being spoken, so
 * it keeps its other meanings. `teaching` is what a spoken request needs: it lets a lesson be spoken
 * and the agent look at the screen. `progress` and `stop` are for the call pill.
 */
export function useLessonVoice(callLive: boolean) {
  const openLeases = useRef(new Map<string, string>());
  const releaseOpenLeases = (): void => {
    const active = [...openLeases.current.entries()];
    openLeases.current.clear();
    for (const [leaseId, conversationId] of active) {
      void screenGrantEnd(conversationId, leaseId).catch(() => undefined);
    }
  };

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
      if (document.querySelector('dialog.onboarding-dialog[open]') !== null) return;
      if (event.key === 'Escape' && lessonVoice.active) lessonVoice.stopAll();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      live = false;
      unlisten?.();
      window.removeEventListener('keydown', onKey);
      releaseOpenLeases();
      detach();
    };
  }, []);

  useEffect(() => {
    if (!callLive) {
      releaseOpenLeases();
      lessonVoice.stopAll(false);
    }
  }, [callLive]);

  const progress = useSyncExternalStore(lessonVoice.subscribe, lessonVoice.getProgress);
  const teaching = useMemo(() => ({
    // A request that cannot be allowed to look at the screen still gets its lesson spoken.
    begin: async (id: string, requestId: string) => {
      openLeases.current.set(requestId, id);
      await lessonVoice.begin(id, requestId);
      await screenGrantBegin(id, requestId).catch(() => undefined);
    },
    allowTurn: (id: string, requestId: string, turnId: string) => {
      lessonVoice.allowTurn(id, requestId, turnId);
    },
    expectLesson: (id: string, requestId: string) => {
      lessonVoice.expectLesson(id, requestId);
    },
    closeTurn: (id: string, turnId: string) => {
      lessonVoice.closeTurn(id, turnId);
    },
    cutShort: (requestId: string) => lessonVoice.cutShort(requestId),
    settled: (id: string) => lessonVoice.settled(id),
    // Looking ends with the request, not with the last sentence being heard.
    finish: async (id: string, requestId: string) => {
      openLeases.current.delete(requestId);
      void screenGrantEnd(id, requestId).catch(() => undefined);
      await lessonVoice.finish(id, requestId);
    },
  }), []);
  return { teaching, progress, stop: () => lessonVoice.stopAll() };
}
