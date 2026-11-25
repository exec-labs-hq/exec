import { Icon, type IconType } from '@astryxdesign/core/Icon';
import type { Clip, Fps } from 'exec-video/model';
import {
  CaptionsGlyph,
  ImageFileGlyph,
  MotionGlyph,
  PreviewGlyph,
  SoundEffectGlyph,
} from '../../../../components/icons/index.js';
import { formatTimecode } from '../model/time-format.js';
import { defaultClipLabel } from './ClipView.js';

const CLIP_KINDS = {
  audio: { icon: SoundEffectGlyph, label: 'Audio clip' },
  caption: { icon: CaptionsGlyph, label: 'Caption clip' },
  image: { icon: ImageFileGlyph, label: 'Image still' },
  motion: { icon: MotionGlyph, label: 'Motion graphic' },
  video: { icon: PreviewGlyph, label: 'Video clip' },
} as const;

export function InspectorHeading({ icon, title, detail }: {
  readonly icon: IconType;
  readonly title: string;
  readonly detail: string;
}) {
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      <span aria-hidden="true" className="grid size-8 shrink-0 place-items-center rounded-sm border border-border/60 bg-muted/50 text-muted-foreground">
        <Icon icon={icon} size="xsm" color="inherit" />
      </span>
      <div className="min-w-0">
        <h2 title={title} className="truncate type-caption font-semibold text-foreground">{title}</h2>
        <p title={detail} className="truncate type-micro text-muted-foreground">{detail}</p>
      </div>
    </div>
  );
}

export function ClipSelectionHeading({ clip, fps, trackName }: {
  readonly clip: Clip;
  readonly fps: Fps;
  readonly trackName: string | undefined;
}) {
  const kind = CLIP_KINDS[clip.type === 'media' ? clip.mediaKind : clip.type];
  return (
    <header className="space-y-2.5 border-b border-border px-3 pt-3 pb-2.5">
      <InspectorHeading
        icon={kind.icon}
        title={defaultClipLabel(clip)}
        detail={trackName && trackName !== kind.label ? `${kind.label} - ${trackName}` : kind.label}
      />
      <dl className="grid grid-cols-2 gap-1.5 type-micro text-muted-foreground">
        <div className="flex items-center justify-between gap-1.5 rounded-sm border border-border/60 bg-muted/40 px-2.5 py-1.5">
          <dt>Start</dt>
          <dd className="font-medium text-foreground tabular-nums">{formatTimecode(clip.start, fps)}</dd>
        </div>
        <div className="flex items-center justify-between gap-1.5 rounded-sm border border-border/60 bg-muted/40 px-2.5 py-1.5">
          <dt>Duration</dt>
          <dd className="font-medium text-foreground tabular-nums">{formatTimecode(clip.dur, fps)}</dd>
        </div>
      </dl>
    </header>
  );
}
