import { getBlock, instantiate } from '../blocks/registry.js';
import { sha256Hex } from '../model/sha256.js';
import type { Timeline } from '../model/types.js';
import { utf8ByteLength } from '../motion/types.js';
import { buildTemplateOps } from './build.js';
import type { TemplateDefinition } from './types.js';

/** Materialize the same authored cut as the edit batch, with in-memory sources for playback and poster capture. */
export function buildTemplateTimeline(
  template: TemplateDefinition,
  hashFragment: (html: string) => string = (html) => sha256Hex(html).slice(0, 40),
): {
  timeline: Timeline;
  fragments: Record<string, string>;
} {
  const [first, ...ops] = buildTemplateOps(template);
  if (first?.op !== 'settings') throw new Error('Template settings are missing.');
  const { width, height, fps } = first;
  const tracks: Timeline['tracks'] = [];
  const clips: Timeline['clips'] = [];
  const fragments: Record<string, string> = {};

  for (const op of ops) {
    if (op.op === 'track_add') {
      tracks.push({ id: op.id, kind: op.kind, name: op.name, order: tracks.length, muted: false, locked: false, gainDb: 0 });
    } else if (op.op === 'place') {
      const { blockId, name, dur } = op.clip;
      const block = getBlock(blockId);
      if (!block) throw new Error(`Template "${template.id}" names an unknown block.`);
      const { html, params, paramDefs, scene } = instantiate(blockId, op.clip.params, { width, height });
      const hash = hashFragment(html);
      fragments[hash] = html;
      clips.push({
        id: `template_${clips.length}`, type: 'motion', track: op.track, start: op.start, dur, blockId, name,
        source: { hash, ext: 'html', bytes: utf8ByteLength(html) }, revision: 1, params, paramDefs, assets: {},
        scope: block.scope, ...(scene && { scene }),
      });
    }
  }

  return { timeline: { settings: { width, height, fps }, tracks, clips }, fragments };
}
