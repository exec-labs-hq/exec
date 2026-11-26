import { isCssColor, type Fps, type TimelineSettings } from 'exec-video/model';
import type { Map as YMap } from 'yjs';

export const DEFAULT_TIMELINE_SETTINGS: TimelineSettings = { width: 1920, height: 1080, fps: 30 };

export function readTimelineSettings(map?: YMap<unknown>): TimelineSettings {
  const { width, height, fps } = DEFAULT_TIMELINE_SETTINGS;
  const background = map?.get('background');
  return {
    width: Number(map?.get('width') ?? width),
    height: Number(map?.get('height') ?? height),
    fps: Number(map?.get('fps') ?? fps) as Fps,
    ...(isCssColor(background) && { background }),
  };
}

export function writeTimelineSettings(map: YMap<unknown>, next: TimelineSettings): void {
  for (const key of ['width', 'height', 'fps', 'background'] as const) {
    const value = next[key];
    if (value === undefined) map.delete(key);
    else if (map.get(key) !== value) map.set(key, value);
  }
}
