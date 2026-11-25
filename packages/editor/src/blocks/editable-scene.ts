import { SCENE_TICKS, type MotionScene } from '../model/scene.js';
import type { BlockDefinition } from './types.js';

export const EDITABLE_SCENE_BLOCK: BlockDefinition = {
  meta: {
    id: 'editable-scene', name: 'Editable Scene', family: 'overlay', scope: 'overlay',
    blurb: 'Build a scene from text, shapes, images, and keyframes.',
    defaultMs: 4000, minMs: 200, maxMs: 30000, aspects: ['any'], params: [], assets: [],
    origin: 'exec', license: 'original', previewPending: true,
  },
  html: '<template><div id="root" data-composition-id="$ID" data-width="$W" data-height="$H"></div><script>window.__timelines["$ID"] = gsap.timeline({ paused: true });</script></template>',
};

export function buildEditableScene(width: number, height: number): MotionScene {
  return {
    revision: 1, width, height,
    layers: [{
      id: 'headline', kind: 'text', name: 'Headline', text: 'Your headline', color: '#ffffff',
      x: Math.round(width * 0.1), y: Math.round(height * 0.42),
      width: Math.round(width * 0.8), height: Math.round(height * 0.2), fontSize: Math.round(Math.min(width, height) * 0.1),
      start: 0, end: SCENE_TICKS, keyframes: [{ at: 0, x: 0, y: 0, scale: 1, rotation: 0, opacity: 1, ease: 'linear' }],
    }],
  };
}
