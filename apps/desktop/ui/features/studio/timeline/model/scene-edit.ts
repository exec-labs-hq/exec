import { SCENE_TICKS, type SceneKeyframe, type SceneLayer } from 'exec-video/model';

export const sceneClamp = (n: number, min: number, max: number): number => Math.min(max, Math.max(min, n));
export const scenePercent = (tick: number): string => `${tick / SCENE_TICKS * 100}%`;
export const sceneTick = (frame: number, duration: number): number =>
  sceneClamp(Math.round(frame * SCENE_TICKS / Math.max(1, duration)), 0, SCENE_TICKS);
export const sceneFrame = (tick: number, duration: number): number => Math.round(tick * duration / SCENE_TICKS);
export const keyframeTick = (layer: SceneLayer, at: number): number =>
  layer.start + at * (layer.end - layer.start) / SCENE_TICKS;
export const layerTick = (layer: SceneLayer, tick: number): number =>
  sceneClamp(Math.round((tick - layer.start) * SCENE_TICKS / (layer.end - layer.start)), 0, SCENE_TICKS);

export function changeLayerTime(layer: SceneLayer, edge: 'move' | 'start' | 'end', delta: number, duration: number): SceneLayer {
  const length = layer.end - layer.start;
  const minimum = Math.min(length, Math.max(1, sceneTick(1, duration)));
  if (edge === 'start') return { ...layer, start: sceneClamp(layer.start + delta, 0, layer.end - minimum) };
  if (edge === 'end') return { ...layer, end: sceneClamp(layer.end + delta, layer.start + minimum, SCENE_TICKS) };
  const start = sceneClamp(layer.start + delta, 0, SCENE_TICKS - length);
  return { ...layer, start, end: start + length };
}

export function retimeKeyframe(layer: SceneLayer, at: number, tick: number): { layer: SceneLayer; at: number } {
  const index = layer.keyframes.findIndex((point) => point.at === at);
  if (index < 1) return { layer, at };
  const min = layer.keyframes[index - 1]!.at + 1;
  const next = layer.keyframes[index + 1];
  const movedAt = sceneClamp(layerTick(layer, tick), min, next ? next.at - 1 : SCENE_TICKS);
  if (at === movedAt) return { layer, at };
  const keyframes = layer.keyframes.map((point) => point.at === at ? { ...point, at: movedAt } : point);
  return { layer: { ...layer, keyframes }, at: movedAt };
}

export function setSceneKeyframe(layer: SceneLayer, value: SceneKeyframe): SceneLayer {
  const keyframes = layer.keyframes.filter((point) => point.at !== value.at);
  keyframes.push(value);
  keyframes.sort((a, b) => a.at - b.at);
  return { ...layer, keyframes };
}

export function moveSceneLayer(layer: SceneLayer, x: number, y: number): SceneLayer {
  const xs = layer.keyframes.map((point) => point.x);
  const ys = layer.keyframes.map((point) => point.y);
  const dx = sceneClamp(Math.round(x), -16384 - Math.min(...xs), 16384 - Math.max(...xs));
  const dy = sceneClamp(Math.round(y), -16384 - Math.min(...ys), 16384 - Math.max(...ys));
  if (dx === 0 && dy === 0) return layer;
  return {
    ...layer,
    keyframes: layer.keyframes.map((point) => ({ ...point, x: point.x + dx, y: point.y + dy })),
  };
}
