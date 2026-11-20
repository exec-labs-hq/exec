import type { Editor } from '@exec-studio/core/editor';
import type { ProjectDoc } from '@exec-studio/sync';
import type { Timeline } from 'exec-video/model';
import type { TimelineEditOp } from '../../../../platform/tauri/studio/timeline.js';
import {
  assetDurationFrames,
  assetSourcePayload,
  collectProjectAssets,
  extractEditorNodeAsset,
  nextUniqueTrackId,
  type TimelineAssetItem,
} from './asset-items.js';

export { assetDurationFrames, collectProjectAssets, extractEditorNodeAsset, type TimelineAssetItem };

export function buildAddNodesToTimelineOps(
  items: readonly TimelineAssetItem[],
  timeline: Timeline,
  options?: { readonly preferredTrackId?: string | undefined; readonly startFrame?: number | undefined },
): TimelineEditOp[] {
  const ordered = [...items].sort(
    (a, b) => (a.y ?? 0) - (b.y ?? 0) || (a.x ?? 0) - (b.x ?? 0) || ((a.nodeId ?? a.hash) < (b.nodeId ?? b.hash) ? -1 : 1),
  );
  if (ordered.length === 0) return [];
  const ops: TimelineEditOp[] = [];
  const reserved = new Set<string>();
  const fps = timeline.settings.fps;
  const preferred = options?.preferredTrackId
    ? timeline.tracks.find((t) => t.id === options.preferredTrackId && !t.locked)
    : undefined;
  let vidTrackId = timeline.tracks.find((t) => t.kind === 'video' && !t.locked)?.id;
  let audTrackId = preferred && (preferred.kind === 'music' || preferred.kind === 'voice' || preferred.kind === 'sfx')
    ? preferred.id
    : timeline.tracks.find((t) => (t.kind === 'music' || t.kind === 'voice' || t.kind === 'sfx') && !t.locked)?.id;
  let vidCursor = vidTrackId ? timeline.clips.filter((c) => c.track === vidTrackId).reduce((m, c) => Math.max(m, c.start + c.dur), 0) : 0;
  let audCursor = options?.startFrame !== undefined
    ? Math.max(0, Math.round(options.startFrame))
    : audTrackId ? timeline.clips.filter((c) => c.track === audTrackId).reduce((m, c) => Math.max(m, c.start + c.dur), 0) : 0;

  for (const item of ordered.slice(0, 60)) {
    const dur = assetDurationFrames(item, fps);
    const src = assetSourcePayload(item);
    if (item.mediaKind === 'audio') {
      if (!audTrackId) {
        audTrackId = nextUniqueTrackId(timeline.tracks, 't_aud', reserved);
        reserved.add(audTrackId);
        ops.push({ op: 'track_add', id: audTrackId, kind: 'music', name: 'Music 1' });
      }
      ops.push({ op: 'place', track: audTrackId, start: audCursor, clip: { type: 'media', mediaKind: 'audio', dur, src } });
      audCursor += dur;
    } else {
      if (!vidTrackId) {
        vidTrackId = nextUniqueTrackId(timeline.tracks, 't_vid', reserved);
        reserved.add(vidTrackId);
        ops.push({ op: 'track_add', id: vidTrackId, kind: 'video', name: 'Video 1' });
      }
      ops.push({ op: 'place', track: vidTrackId, start: vidCursor, clip: { type: 'media', mediaKind: item.mediaKind, dur, src } });
      vidCursor += dur;
    }
  }
  return ops;
}

export function buildAddSelectionToTimelineOps(args: {
  readonly editor: Editor;
  readonly project: ProjectDoc | null;
  readonly timeline: Timeline;
  readonly nodeIds?: Iterable<string>;
}): TimelineEditOp[] {
  const ids = [...(args.nodeIds ?? args.editor.state.selectedIds)];
  const items = ids.map((id) => extractEditorNodeAsset(args.editor, args.project, id)).filter((i): i is TimelineAssetItem => i !== null);
  return buildAddNodesToTimelineOps(items, args.timeline);
}
