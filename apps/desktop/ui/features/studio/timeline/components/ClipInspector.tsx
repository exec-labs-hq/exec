import { useEffect, useRef } from 'react';
import { Crosshair, RefreshCw, Volume2, VolumeX } from 'lucide-react';
import type { Clip, StillMotion, Timeline, Track } from 'exec-video/model';
import type { TimelineEditOp } from '../../../../platform/tauri/studio/timeline.js';
import { isAssetCompatibleWithTrack, type TimelineAssetItem } from '../model/asset-items.js';
import { SPEED_OPTIONS, STILL_MOTION_OPTIONS, gainToPercent, percentToGain } from '../model/inspector-options.js';
import { buildReplaceSourceOps } from '../model/ops-builders.js';
import { defaultClipLabel } from './ClipView.js';
import { TransitionMenu } from './TransitionMenu.js';

export interface ClipInspectorProps {
  readonly projectId: string;
  readonly clip: Clip;
  readonly track: Track | undefined;
  readonly timeline: Timeline;
  readonly assets: readonly TimelineAssetItem[];
  readonly ripple: boolean;
  readonly onDispatchOps: (ops: readonly TimelineEditOp[]) => void;
  readonly onRevealNode?: (nodeId: string) => void;
}

function useNumericCommit(value: number, onCommit: (next: number) => void) {
  const ref = useRef<HTMLInputElement | null>(null);
  const cbRef = useRef(onCommit);
  cbRef.current = onCommit;
  useEffect(() => {
    if (ref.current) ref.current.value = String(value);
  }, [value]);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const handler = () => {
      const parsed = Number(el.value);
      if (Number.isFinite(parsed)) cbRef.current(parsed);
    };
    el.addEventListener('change', handler);
    return () => el.removeEventListener('change', handler);
  }, []);
  return ref;
}

export function ClipInspector({
  clip, track, timeline, assets, ripple, onDispatchOps, onRevealNode,
}: ClipInspectorProps) {
  const mediaClip = clip.type === 'media' ? clip : null;
  const maxFade = Math.max(0, Math.floor(clip.dur / 2));

  const gainRef = useNumericCommit(mediaClip ? gainToPercent(mediaClip.gain) : 100, (pct) => {
    if (mediaClip) onDispatchOps([{ op: 'set', id: mediaClip.id, patch: { gain: percentToGain(pct) } }]);
  });
  const fadeInRef = useNumericCommit(mediaClip?.fadeInF ?? 0, (val) => {
    if (mediaClip) onDispatchOps([{ op: 'set', id: mediaClip.id, patch: { fadeInF: Math.max(0, Math.min(maxFade, Math.round(val))) } }]);
  });
  const fadeOutRef = useNumericCommit(mediaClip?.fadeOutF ?? 0, (val) => {
    if (mediaClip) onDispatchOps([{ op: 'set', id: mediaClip.id, patch: { fadeOutF: Math.max(0, Math.min(maxFade, Math.round(val))) } }]);
  });

  if (!mediaClip) {
    return (
      <div className="flex flex-col gap-2 p-2.5 type-micro text-muted-foreground">
        <p className="font-medium text-foreground">{defaultClipLabel(clip)}</p>
        <p>Starts at frame {clip.start} ({clip.dur} frames).</p>
      </div>
    );
  }

  const isVisual = mediaClip.mediaKind === 'video' || mediaClip.mediaKind === 'image';
  const isVideo = mediaClip.mediaKind === 'video';
  const isImage = mediaClip.mediaKind === 'image';
  const isAudioBearing = isVideo || mediaClip.mediaKind === 'audio';
  const canTransition = Boolean(track && (track.kind === 'video' || track.kind === 'overlay'));
  const siblings = timeline.clips.filter((c) => c.track === mediaClip.track).sort((a, b) => a.start - b.start);
  const clipIdx = siblings.findIndex((c) => c.id === mediaClip.id);
  const prevClip = clipIdx > 0 ? siblings[clipIdx - 1]! : null;
  const compatibleSources = track
    ? assets.filter((a) => isAssetCompatibleWithTrack(a, track.kind) && (a.nodeId ? a.nodeId !== mediaClip.src?.node : a.hash !== mediaClip.src?.hash))
    : [];

  return (
    <div className="flex flex-col gap-2 p-2.5 type-micro text-foreground">
      <div className="flex items-center justify-between gap-1.5 border-b border-border pb-1.5">
        <span className="truncate font-medium">{defaultClipLabel(mediaClip)}</span>
        {mediaClip.src?.node && onRevealNode && (
          <button
            type="button" aria-label="Reveal on canvas" onClick={() => onRevealNode(mediaClip.src!.node!)}
            className="inline-flex items-center gap-1 rounded-compact-control border border-border bg-control px-1.5 py-0.5 text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-accent hover:text-foreground"
          >
            <Crosshair size={10} />
            <span>Reveal</span>
          </button>
        )}
      </div>

      {isAudioBearing && (
        <div className="flex items-center justify-between gap-2">
          <span className="text-muted-foreground">Speed</span>
          <select
            aria-label="Clip speed" value={String(mediaClip.speed)}
            onChange={(ev) => onDispatchOps([{ op: 'set', id: mediaClip.id, patch: { speed: Number(ev.currentTarget.value) } }])}
            className="h-6 rounded-sm border border-border bg-control px-1.5 type-micro text-foreground outline-none focus-visible:ring-1 focus-visible:ring-primary"
          >
            {SPEED_OPTIONS.map((sp) => <option key={sp} value={String(sp)}>{sp}x</option>)}
          </select>
        </div>
      )}

      {isVisual && (
        <div className="flex items-center justify-between gap-2">
          <span className="text-muted-foreground">Fit</span>
          <div className="inline-flex rounded-sm border border-border bg-muted p-0.5">
            {(['cover', 'contain'] as const).map((fitMode) => (
              <button
                key={fitMode} type="button" aria-label={`Fit ${fitMode}`} aria-pressed={mediaClip.fit === fitMode}
                onClick={() => onDispatchOps([{ op: 'set', id: mediaClip.id, patch: { fit: fitMode } }])}
                className={`rounded-compact-control px-2 py-0.5 capitalize transition-colors duration-(--duration-fast) ${
                  mediaClip.fit === fitMode ? 'bg-control font-medium text-foreground' : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {fitMode}
              </button>
            ))}
          </div>
        </div>
      )}

      {isImage && (
        <div className="flex items-center justify-between gap-2">
          <span className="text-muted-foreground">Motion</span>
          <select
            aria-label="Still motion" value={mediaClip.stillMotion ?? 'none'}
            onChange={(ev) => onDispatchOps([{ op: 'set', id: mediaClip.id, patch: { stillMotion: ev.currentTarget.value as StillMotion } }])}
            className="h-6 rounded-sm border border-border bg-control px-1.5 type-micro text-foreground outline-none focus-visible:ring-1 focus-visible:ring-primary"
          >
            {STILL_MOTION_OPTIONS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
          </select>
        </div>
      )}

      {isAudioBearing && (
        <div className="flex items-center justify-between gap-2">
          <span className="text-muted-foreground">Volume (%)</span>
          <div className="flex items-center gap-1">
            {isVideo && (
              <button
                type="button" aria-label="Mute clip audio" aria-pressed={mediaClip.muteSource}
                onClick={() => onDispatchOps([{ op: 'set', id: mediaClip.id, patch: { muteSource: !mediaClip.muteSource } }])}
                className={`inline-flex h-6 w-6 items-center justify-center rounded-sm border border-border ${mediaClip.muteSource ? 'bg-accent text-act' : 'bg-control text-muted-foreground hover:text-foreground'}`}
              >
                {mediaClip.muteSource ? <VolumeX size={11} /> : <Volume2 size={11} />}
              </button>
            )}
            <input ref={gainRef} type="number" aria-label="Clip volume percent" min={0} max={398} defaultValue={gainToPercent(mediaClip.gain)}
              className="h-6 w-16 rounded-sm border border-border bg-control px-1.5 text-right tabular-nums outline-none focus-visible:ring-1 focus-visible:ring-primary" />
          </div>
        </div>
      )}

      <div className="grid grid-cols-2 gap-1.5">
        <label className="flex flex-col gap-0.5 text-muted-foreground">
          <span>Fade in (f)</span>
          <input ref={fadeInRef} type="number" aria-label="Fade in frames" min={0} max={maxFade} defaultValue={mediaClip.fadeInF}
            className="h-6 rounded-sm border border-border bg-control px-1.5 text-right text-foreground tabular-nums outline-none focus-visible:ring-1 focus-visible:ring-primary" />
        </label>
        <label className="flex flex-col gap-0.5 text-muted-foreground">
          <span>Fade out (f)</span>
          <input ref={fadeOutRef} type="number" aria-label="Fade out frames" min={0} max={maxFade} defaultValue={mediaClip.fadeOutF}
            className="h-6 rounded-sm border border-border bg-control px-1.5 text-right text-foreground tabular-nums outline-none focus-visible:ring-1 focus-visible:ring-primary" />
        </label>
      </div>

      {canTransition && (
        <TransitionMenu clip={mediaClip} prevClip={prevClip} timeline={timeline} fps={timeline.settings.fps} ripple={ripple} onDispatchOps={onDispatchOps} />
      )}

      {compatibleSources.length > 0 && (
        <div className="flex flex-col gap-1 border-t border-border pt-2">
          <span className="flex items-center gap-1 text-muted-foreground"><RefreshCw size={10} /> Replace source</span>
          <div className="flex max-h-24 flex-col gap-0.5 overflow-y-auto">
            {compatibleSources.slice(0, 12).map((item) => (
              <button
                key={item.nodeId ?? item.hash} type="button" data-replace-node={item.nodeId ?? ''}
                onClick={() => onDispatchOps(buildReplaceSourceOps({ timeline, clipId: mediaClip.id, src: item.nodeId ? { node: item.nodeId } : { hash: item.hash, ext: item.ext }, keepTrim: true }))}
                className="flex items-center justify-between rounded-compact-control px-1.5 py-1 text-left transition-colors duration-(--duration-fast) hover:bg-accent"
              >
                <span className="truncate">{item.name}</span>
                <span className="shrink-0 text-muted-foreground">{item.mediaKind}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
