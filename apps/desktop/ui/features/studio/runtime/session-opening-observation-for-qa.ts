import type { SessionOpeningStages } from '../model/session-opening.js';

/** One bounded observation; no event subscription, scheduling or session authority. */
export function createSessionOpeningObservationForQa() {
  let active: number[] | null = null;
  let completed: SessionOpeningStages | null = null;
  const clear = () => { active = null; completed = null; };
  return {
    clear,
    get: (): SessionOpeningStages | null => completed ? { ...completed } : null,
    begin() {
      clear();
      const durations = new Array<number>(5);
      active = durations;
      let previous = performance.now();
      let valid = Number.isFinite(previous) && previous >= 0;
      let index = 0;
      const mark = () => {
        if (active !== durations || index >= durations.length) return;
        const current = performance.now();
        const elapsed = current - previous;
        valid &&= Number.isFinite(current) && Number.isFinite(elapsed) && elapsed >= 0;
        durations[index++] = elapsed;
        previous = current;
      };
      return {
        mark,
        complete() {
          if (active !== durations) return;
          mark();
          active = null;
          if (!valid || index !== 5) return;
          completed = {
            setupMs: durations[0]!, nativeOpenMs: durations[1]!,
            snapshotApplyMs: durations[2]!, replicaCreateMs: durations[3]!, finalizeMs: durations[4]!,
          };
        },
      };
    },
  };
}
