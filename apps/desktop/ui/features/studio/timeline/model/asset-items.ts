import type { Editor } from '@exec-studio/core/editor';
import type { ProjectDoc } from '@exec-studio/sync';
import { msToFrames, type ClipMediaKind, type Fps, type TrackKind } from 'exec-video/model';
import { snapshotMediaRecord } from '../../model/media-policy.js';
import { DEFAULT_IMAGE_SECONDS } from './layout.js';

export interface TimelineAssetItem {
  readonly nodeId?: string;
  readonly hash: string;
  readonly ext: string;
  readonly mediaKind: ClipMediaKind;
  readonly durationMs?: number;
  readonly name: string;
  readonly x?: number;
  readonly y?: number;
}

export function assetDurationFrames(item: Pick<TimelineAssetItem, 'mediaKind' | 'durationMs'>, fps: Fps): number {
  const fallback = Math.max(1, Math.round(DEFAULT_IMAGE_SECONDS * fps));
  if (item.mediaKind === 'image' || !item.durationMs || item.durationMs <= 0) return fallback;
  return Math.max(1, msToFrames(item.durationMs, fps));
}

export function assetSourcePayload(item: TimelineAssetItem): { node: string } | { hash: string; ext: string; durationMs?: number } {
  return item.nodeId
    ? { node: item.nodeId }
    : { hash: item.hash, ext: item.ext, ...(item.durationMs !== undefined ? { durationMs: item.durationMs } : {}) };
}

export function isAssetCompatibleWithTrack(item: TimelineAssetItem, kind: TrackKind): boolean {
  return item.mediaKind === 'audio' ? kind === 'music' || kind === 'voice' || kind === 'sfx' : kind === 'video' || kind === 'overlay';
}

export function nextUniqueTrackId(tracks: readonly { readonly id: string }[], prefix: string, extra?: ReadonlySet<string>): string {
  const taken = new Set(tracks.map((t) => t.id));
  let n = tracks.length + 1;
  while (taken.has(`${prefix}_${n}`) || extra?.has(`${prefix}_${n}`)) n += 1;
  return `${prefix}_${n}`;
}

export function extractEditorNodeAsset(editor: Editor, project: ProjectDoc | null, nodeId: string): TimelineAssetItem | null {
  const node = editor.graph.getNode(nodeId);
  if (!node) return null;
  const pos = typeof editor.graph.getAbsolutePosition === 'function' ? editor.graph.getAbsolutePosition(nodeId) : { x: node.x, y: node.y };
  if (node.media) {
    if (node.media.pending || !node.media.hash || !node.media.ext) return null;
    const rec = project ? snapshotMediaRecord(node.media.hash, project.media.get(node.media.hash)) : undefined;
    const durationMs = node.media.durationMs ?? rec?.durationMs;
    return {
      nodeId, hash: node.media.hash, ext: node.media.ext, mediaKind: node.media.kind,
      ...(durationMs !== undefined ? { durationMs } : {}), name: node.name || node.media.kind, x: pos.x, y: pos.y,
    };
  }
  const imgFill = node.fills?.find((f) => f.type === 'IMAGE' && Boolean(f.imageHash));
  if (!imgFill?.imageHash) return null;
  const rec = project ? snapshotMediaRecord(imgFill.imageHash, project.media.get(imgFill.imageHash)) : undefined;
  return {
    nodeId, hash: imgFill.imageHash, ext: rec?.ext ?? 'png', mediaKind: 'image',
    name: node.name || 'Image', x: pos.x, y: pos.y,
  };
}

export function selectionHasTimelineMedia(editor: Editor | null | undefined, project: ProjectDoc | null): boolean {
  if (!editor?.state?.selectedIds?.size) return false;
  for (const id of editor.state.selectedIds) {
    if (extractEditorNodeAsset(editor, project, id) !== null) return true;
  }
  return false;
}

export function collectProjectAssets(project: ProjectDoc | null, editor?: Editor | null): TimelineAssetItem[] {
  const out: TimelineAssetItem[] = [];
  const seenNodes = new Set<string>();
  const seenHashes = new Set<string>();
  if (editor) {
    for (const node of editor.graph.nodes.values()) {
      const item = extractEditorNodeAsset(editor, project, node.id);
      if (item && !seenNodes.has(node.id)) { seenNodes.add(node.id); seenHashes.add(item.hash); out.push(item); }
    }
  } else if (project?.nodes) {
    for (const [nodeId, raw] of project.nodes.entries()) {
      const media = raw?.get?.('media') as { hash?: string; ext?: string; kind?: ClipMediaKind; pending?: boolean; durationMs?: number } | undefined;
      if (!media?.pending && media?.hash && media.ext && media.kind) {
        seenHashes.add(media.hash);
        out.push({ nodeId, hash: media.hash, ext: media.ext, mediaKind: media.kind, ...(media.durationMs ? { durationMs: media.durationMs } : {}), name: String(raw.get('name') ?? media.kind) });
      }
    }
  }
  if (project?.media) {
    for (const [hash, entry] of project.media.entries()) {
      if (seenHashes.has(hash)) continue;
      const rec = snapshotMediaRecord(hash, entry);
      if (!rec) continue;
      out.push({ hash, ext: rec.ext, mediaKind: rec.kind, ...(rec.durationMs !== undefined ? { durationMs: rec.durationMs } : {}), name: `${rec.kind[0]!.toUpperCase()}${rec.kind.slice(1)} ${hash.slice(0, 6)}` });
    }
  }
  return out;
}
