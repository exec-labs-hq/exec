import { useEffect, useReducer } from 'react';

import { EMPTY_VIEW, reduceLesson, type LessonView } from '../../../entities/explanation/model/scene.js';
import { onFade, onScene, teachSnapshot } from '../../../platform/tauri/teach.js';

/**
 * The lesson this window was sent. Scenes and fades arrive from the shell; the window keeps nothing
 * else, so closing and reopening it simply starts empty.
 */
export function useLessonView(): LessonView {
  const [view, dispatch] = useReducer(reduceLesson, EMPTY_VIEW);
  useEffect(() => {
    let live = true;
    const stops: Array<() => void> = [];
    const keep = (stop: () => void): void => {
      if (live) stops.push(stop);
      else stop();
    };
    void onScene((scene) => { if (live) dispatch({ type: 'scene', scene }); }).then(keep);
    void onFade(() => { if (live) dispatch({ type: 'fade', at: Date.now() }); }).then(keep);
    void teachSnapshot().then(({ scenes }) => {
      if (!live) return;
      for (const scene of scenes) dispatch({ type: 'scene', scene });
    });
    return () => {
      live = false;
      stops.forEach((stop) => stop());
    };
  }, []);
  return view;
}
