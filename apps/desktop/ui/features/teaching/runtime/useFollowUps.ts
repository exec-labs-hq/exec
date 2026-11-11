import { useEffect, useRef, useState } from 'react';

import { onFollowUps, teachSnapshot } from '../../../platform/tauri/teach.js';

/** The questions the lesson suggests next. They belong to the lesson on the Board, so a new one clears them. */
export function useFollowUps(lessonId: string | null): string[] {
  const [followUps, setFollowUps] = useState<string[]>([]);
  const previousLessonId = useRef<string | null>(null);
  useEffect(() => {
    let live = true;
    let stop: (() => void) | undefined;
    void onFollowUps((next) => { if (live) setFollowUps(next); }).then((unlisten) => {
      if (live) stop = unlisten;
      else unlisten();
    });
    void teachSnapshot().then(({ followUps: initial }) => {
      if (live && initial.length > 0) {
        setFollowUps((current) => (current.length > 0 ? current : initial));
      }
    });
    return () => { live = false; stop?.(); };
  }, []);
  useEffect(() => {
    if (previousLessonId.current !== null && lessonId !== null && previousLessonId.current !== lessonId) {
      setFollowUps([]);
    }
    previousLessonId.current = lessonId;
  }, [lessonId]);
  return followUps;
}
