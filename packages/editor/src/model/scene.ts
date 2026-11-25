import type { MotionClip, SourceRef } from './types.js';

/** A scene follows its parent clip duration, including when the project frame rate changes. */
export const SCENE_TICKS = 10_000;
export const MAX_SCENE_LAYERS = 32;
export const MAX_SCENE_KEYS = 16;
export const SCENE_IMAGE_EXTENSIONS: ReadonlySet<string> = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif']);
export const SCENE_EASES = ['linear', 'ease-in', 'ease-out', 'ease-in-out'] as const;
export type SceneEase = (typeof SCENE_EASES)[number];

export interface ScenePose {
  x: number;
  y: number;
  scale: number;
  rotation: number;
  opacity: number;
}

export interface SceneKeyframe extends ScenePose {
  /** Position within the layer's own interval, in ticks from 0 to SCENE_TICKS. */
  at: number;
  ease: SceneEase;
}

interface SceneLayerBase {
  id: string;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  origin?: 'center' | 'top-left';
  start: number;
  end: number;
  keyframes: SceneKeyframe[];
}

export type SceneLayer = SceneLayerBase & (
  | { kind: 'element'; anchor: string; textParams?: string[] }
  | { kind: 'text'; text: string; color: string; fontSize: number }
  | { kind: 'shape'; color: string }
  | { kind: 'image'; source: SourceRef }
);

export interface MotionScene {
  /** Checked by the host before a replacement. */
  revision: number;
  width: number;
  height: number;
  /** Back to front. Authored elements retain their source stacking context. */
  layers: SceneLayer[];
}

export const SCENE_EASE_CURVES: Readonly<Record<SceneEase, string>> = {
  linear: 'none', 'ease-in': 'power2.in', 'ease-out': 'power2.out', 'ease-in-out': 'power2.inOut',
};

function ease(progress: number, kind: SceneEase): number {
  if (kind === 'ease-in') return progress ** 3;
  if (kind === 'ease-out') return 1 - (1 - progress) ** 3;
  if (kind === 'ease-in-out') return progress < 0.5 ? 4 * progress ** 3 : 1 - (-2 * progress + 2) ** 3 / 2;
  return progress;
}

export function sampleScenePose(layer: SceneLayer, tick: number): ScenePose {
  const at = ((tick - layer.start) / (layer.end - layer.start)) * SCENE_TICKS;
  const index = layer.keyframes.findIndex((key) => key.at > at);
  const from = layer.keyframes[index === -1 ? layer.keyframes.length - 1 : Math.max(0, index - 1)]!;
  const to = index > 0 ? layer.keyframes[index]! : from;
  const p = from === to ? 0 : ease((at - from.at) / (to.at - from.at), to.ease);
  return {
    x: from.x + (to.x - from.x) * p,
    y: from.y + (to.y - from.y) * p,
    scale: from.scale + (to.scale - from.scale) * p,
    rotation: from.rotation + (to.rotation - from.rotation) * p,
    opacity: from.opacity + (to.opacity - from.opacity) * p,
  };
}

export function motionAssetSources(clip: MotionClip): SourceRef[] {
  return [
    ...Object.keys(clip.assets).sort().map((key) => clip.assets[key]!),
    ...(clip.scene?.layers.flatMap((layer) => layer.kind === 'image' ? [layer.source] : []) ?? []),
  ];
}

export interface SceneEdit {
  expectedRevision: number;
  layers: SceneLayer[];
}
