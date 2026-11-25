import { getBlock, instantiate, listBlocks, type BlockBrand, type BlockMeta } from 'exec-video/blocks';
import { msToFrames, type Timeline } from 'exec-video/model';
import type { TimelineEditOp } from '../../../../platform/tauri/studio/timeline.js';
import { nextUniqueTrackId } from './asset-items.js';

export { extractProjectBrand, extractProjectFontFamilies } from './motion-prompt.js';

export type GalleryFamilyFilter =
  | 'all'
  | 'title'
  | 'lower-third'
  | 'data'
  | 'brand'
  | 'ui'
  | 'transition'
  | 'background'
  | 'overlay';

export const BLOCK_FAMILIES: ReadonlyArray<{ readonly id: GalleryFamilyFilter; readonly label: string }> = [
  { id: 'all', label: 'All categories' },
  { id: 'title', label: 'Titles' },
  { id: 'lower-third', label: 'Lower thirds' },
  { id: 'data', label: 'Data' },
  { id: 'brand', label: 'Brand' },
  { id: 'ui', label: 'UI' },
  { id: 'transition', label: 'Transitions' },
  { id: 'background', label: 'Backdrops' },
  { id: 'overlay', label: 'Overlays' },
];

export function filterMotionBlocks(query: string, family: GalleryFamilyFilter): BlockMeta[] {
  return listBlocks({ ...(family !== 'all' ? { family } : {}), ...(query.trim() ? { query: query.trim() } : {}) });
}

export function buildInsertMotionBlockOps(args: {
  readonly blockId: string;
  readonly timeline: Timeline;
  readonly playheadFrame: number;
  readonly brand?: BlockBrand;
}): TimelineEditOp[] {
  const meta = getBlock(args.blockId);
  if (!meta) return [];
  const inst = instantiate(args.blockId, {}, { width: args.timeline.settings.width, height: args.timeline.settings.height, brand: args.brand });
  const dur = Math.max(1, msToFrames(meta.defaultMs, args.timeline.settings.fps));
  const start = Math.max(0, Math.round(args.playheadFrame));
  const unlocked = args.timeline.tracks.filter((t) => t.kind === 'motion' && !t.locked);
  const freeTrack = unlocked.find((t) => !args.timeline.clips.some((c) => c.track === t.id && c.start < start + dur && c.start + c.dur > start));
  const ops: TimelineEditOp[] = [];
  let trackId = freeTrack?.id;
  let placeStart: number | 'end' = start;
  if (!trackId) {
    if (args.timeline.tracks.length < 32) {
      trackId = nextUniqueTrackId(args.timeline.tracks, 't_mot');
      ops.push({ op: 'track_add', id: trackId, kind: 'motion', name: unlocked.length === 0 ? 'Motion' : `Motion ${unlocked.length + 1}` });
    } else if (unlocked[0]) {
      trackId = unlocked[0].id;
      placeStart = 'end';
    } else return [];
  }
  ops.push({ op: 'place', track: trackId, start: placeStart, clip: { type: 'motion', blockId: meta.id, name: meta.name, dur, scope: meta.scope, params: inst.params, paramDefs: inst.paramDefs, assets: {}, source: { hash: '', ext: 'html' } } });
  return ops;
}
