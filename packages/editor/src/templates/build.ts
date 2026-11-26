import { getBlock } from '../blocks/registry.js';
import { msToFrames } from '../model/time.js';
import type { TemplateDefinition, TemplateOp, TemplateTrack } from './types.js';

const FPS = 30;
const SIZES = { '16:9': [1920, 1080], '9:16': [1080, 1920] } as const;

export const TEMPLATE_TRACKS: ReadonlyArray<{ id: string; role: TemplateTrack; name: string }> = [
  { id: 't_backdrop', role: 'backdrop', name: 'Backdrop' },
  { id: 't_main', role: 'main', name: 'Scenes' },
  { id: 't_accent', role: 'accent', name: 'Accents' },
];
export const TEMPLATE_MUSIC_TRACK = { id: 'a_music', name: 'Music' } as const;

/**
 * The ops that turn an empty timeline into the template: settings, tracks bottom to top, one
 * motion clip per scene (the host instantiates each block with the project brand), and an empty
 * music track when the template defines a score.
 */
export function buildTemplateOps(template: TemplateDefinition): TemplateOp[] {
  const [width, height] = SIZES[template.aspect];
  const ops: TemplateOp[] = [{ op: 'settings', width, height, fps: FPS, require_empty: true }];
  for (const track of TEMPLATE_TRACKS) {
    ops.push({ op: 'track_add', id: track.id, kind: 'motion', name: track.name });
  }
  if (template.music) ops.push({ op: 'track_add', id: TEMPLATE_MUSIC_TRACK.id, kind: 'music', name: TEMPLATE_MUSIC_TRACK.name });
  for (const scene of template.scenes) {
    const track = TEMPLATE_TRACKS.find((t) => t.role === scene.track);
    const block = getBlock(scene.block);
    if (!track || !block) throw new Error(`Template "${template.id}" names an unknown track or block.`);
    ops.push({
      op: 'place',
      track: track.id,
      start: msToFrames(scene.atMs, FPS),
      clip: {
        type: 'motion',
        blockId: block.id,
        name: scene.name ?? block.name,
        dur: msToFrames(scene.durMs, FPS),
        params: { ...scene.params },
      },
    });
  }
  return ops;
}
