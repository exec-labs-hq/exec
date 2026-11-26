import { SCENE_IMAGE_EXTENSIONS, SCENE_TICKS, type MotionScene, type SceneLayer } from 'exec-video/model';
import type { TimelineAssetItem } from './asset-items.js';

export function getSceneImageAssets(assets: readonly TimelineAssetItem[]) {
  const images = new Map<string, TimelineAssetItem>();
  for (const asset of assets) {
    if (asset.mediaKind === 'image' && SCENE_IMAGE_EXTENSIONS.has(asset.ext) && !images.has(asset.hash)) images.set(asset.hash, asset);
  }
  return [...images.values()];
}

export function makeSceneLayer(
  scene: MotionScene,
  kind: 'text' | 'shape' | 'image',
  start: number,
  image?: TimelineAssetItem,
): SceneLayer {
  const extent = Math.min(scene.width, scene.height);
  const width = Math.round(kind === 'text' ? scene.width * 0.66 : extent * 0.45);
  const height = Math.round(extent * (kind === 'shape' ? 0.20 : 0.32));
  const base = {
    id: `layer-${crypto.randomUUID()}`,
    name: kind === 'text' ? 'Text' : kind === 'shape' ? 'Rectangle' : image!.name.trim().slice(0, 128) || 'Image',
    x: Math.round((scene.width - width) / 2), y: Math.round((scene.height - height) / 2),
    width, height, start, end: SCENE_TICKS,
    keyframes: [{ at: 0, x: 0, y: 0, scale: 1, rotation: 0, opacity: 1, ease: 'linear' as const }],
  };
  if (kind === 'image') return { ...base, kind, source: { hash: image!.hash, ext: image!.ext } };
  const h = String.fromCharCode(35);
  if (kind === 'shape') return { ...base, kind, color: `${h}7f8cff` };
  return { ...base, kind, text: 'Your text', color: `${h}ffffff`, fontSize: Math.round(extent * 0.08) };
}
