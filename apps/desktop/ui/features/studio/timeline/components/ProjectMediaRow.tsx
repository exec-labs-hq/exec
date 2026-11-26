import type { DragEvent as ReactDragEvent } from 'react';
import { Icon, type IconType } from '@astryxdesign/core/Icon';
import type { ClipMediaKind } from 'exec-video/model';
import { IconAction } from '../../../../components/IconAction.js';
import { ImageFileGlyph, MusicGlyph, NewGlyph, PreviewGlyph } from '../../../../components/icons/index.js';
import { studioMediaLease, studioMediaLeasedSource } from '../../../../platform/tauri/studio/media-lease.js';
import { studioMediaDerivedSource, studioMediaPreviewSource } from '../../../../platform/tauri/studio/media.js';
import type { TimelineAssetItem } from '../model/asset-items.js';
import { TIMELINE_ASSET_MIME } from '../model/layout.js';
import type { AudioPreview } from '../runtime/useAudioPreview.js';
import { AudioPreviewButton, audioPreviewTime } from './AudioPreviewButton.js';

const MEDIA_ICONS: Readonly<Record<ClipMediaKind, IconType>> = {
  image: ImageFileGlyph,
  video: PreviewGlyph,
  audio: MusicGlyph,
};

function assetThumbUrl(projectId: string, item: TimelineAssetItem): string | null {
  if (item.mediaKind === 'image') {
    const ext = item.ext.toLowerCase();
    if (ext === 'png' || ext === 'jpg' || ext === 'jpeg' || ext === 'webp' || ext === 'gif') {
      return studioMediaPreviewSource(projectId, item.hash, ext);
    }
    return null;
  }
  if (item.mediaKind === 'video') {
    return studioMediaDerivedSource(projectId, item.hash, 'poster-v1.jpg');
  }
  return null;
}

export function ProjectMediaRow({ projectId, item, onAdd, preview }: {
  readonly projectId: string;
  readonly item: TimelineAssetItem;
  readonly onAdd: (item: TimelineAssetItem) => void;
  readonly preview?: AudioPreview | undefined;
}) {
  const thumb = assetThumbUrl(projectId, item);
  const mediaIcon = MEDIA_ICONS[item.mediaKind];
  const duration = item.durationMs && item.durationMs > 0 ? item.durationMs / 1000 : null;
  const id = item.nodeId ?? item.hash;
  const audio = {
    id,
    label: item.name,
    durationMs: item.durationMs,
    source: async () => {
      const lease = await studioMediaLease({ project_id: projectId, hash: item.hash });
      const url = studioMediaLeasedSource(projectId, item.hash, { kind: 'original', ext: item.ext.toLowerCase() }, lease.token);
      return url ? { url, expiresAt: Date.now() + lease.expiresInMs } : null;
    },
  };
  const durationLabel = audioPreviewTime(preview, id, duration !== null ? `${duration.toFixed(1)}s` : '');
  const drag = (event: ReactDragEvent<HTMLLIElement>) => {
    event.dataTransfer.effectAllowed = 'copy';
    event.dataTransfer.setData(TIMELINE_ASSET_MIME, JSON.stringify({ items: [item] }));
  };

  return (
    <li
      draggable
      data-asset-key={item.nodeId ?? item.hash}
      onDragStart={drag}
      className="group flex cursor-grab items-center gap-2.5 px-2.5 py-2 transition-colors duration-(--duration-fast) interactive-surface focus-within:bg-muted/60"
    >
      {item.mediaKind === 'audio' && preview ? (
        <AudioPreviewButton item={audio} preview={preview} />
      ) : (
        <div className="grid h-8 w-11 shrink-0 place-items-center overflow-hidden rounded-compact-control border border-border/60 bg-muted/50 text-muted-foreground">
          {thumb ? (
            <img src={thumb} alt="" className="h-full w-full object-cover" loading="lazy" decoding="async" />
          ) : (
            <span aria-hidden="true" className="inline-flex">
              <Icon icon={mediaIcon} size="xsm" color="inherit" />
            </span>
          )}
        </div>
      )}
      <div className="min-w-0 flex-1">
        <p className="truncate type-caption font-medium text-foreground" title={item.name}>{item.name}</p>
        <p className="truncate type-micro text-muted-foreground tabular-nums">
          <span className="uppercase">{item.ext}</span>{durationLabel && ` - ${durationLabel}`}
        </p>
      </div>
      <IconAction
        size="compact"
        icon={NewGlyph}
        label={`Add ${item.name} to timeline`}
        onClick={() => onAdd(item)}
      />
    </li>
  );
}
