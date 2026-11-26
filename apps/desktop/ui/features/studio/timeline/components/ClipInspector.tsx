import { useEffect, useId, useRef } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import type { MediaClip, StillMotion, Timeline, Track } from 'exec-video/model';
import { ErrorNotice } from '../../../../components/ErrorNotice.js';
import { IconAction } from '../../../../components/IconAction.js';
import { ChevronDownGlyph, CrosshairGlyph, ReplaceSourceGlyph, VolumeGlyph, VolumeMutedGlyph } from '../../../../components/icons/index.js';
import type { TimelineEditOp } from '../../../../platform/tauri/studio/timeline.js';
import { isAssetCompatibleWithTrack, type TimelineAssetItem } from '../model/asset-items.js';
import { SPEED_OPTIONS, STILL_MOTION_OPTIONS, gainToPercent, percentToGain } from '../model/inspector-options.js';
import { buildReplaceSourceOps } from '../model/ops-builders.js';
import { INSPECTOR_FIELD } from './inspector-classes.js';
import { TransitionMenu } from './TransitionMenu.js';

export interface ClipInspectorProps {
  readonly projectId: string;
  readonly clip: MediaClip;
  readonly track: Track | undefined;
  readonly timeline: Timeline;
  readonly assets: readonly TimelineAssetItem[];
  readonly ripple: boolean;
  readonly onDispatchOps: (ops: readonly TimelineEditOp[]) => void;
  readonly onRevealNode?: (nodeId: string) => void;
  readonly onRetryAudio?: (() => void) | undefined;
}

function useNumericCommit(value: number, onCommit: (next: number) => void) {
  const ref = useRef<HTMLInputElement | null>(null);
  const cbRef = useRef(onCommit);
  cbRef.current = onCommit;
  useEffect(() => { if (ref.current) ref.current.value = String(value); }, [value]);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const handler = () => { const parsed = Number(el.value); if (Number.isFinite(parsed)) cbRef.current(parsed); };
    el.addEventListener('change', handler);
    return () => el.removeEventListener('change', handler);
  }, []);
  return ref;
}

export function ClipInspector({
  clip: mediaClip, track, timeline, assets, ripple, onDispatchOps, onRevealNode, onRetryAudio,
}: ClipInspectorProps) {
  const volumeId = useId();
  const maxFade = Math.max(0, Math.floor(mediaClip.dur / 2));
  const gainRef = useNumericCommit(gainToPercent(mediaClip.gain), (pct) => onDispatchOps([{ op: 'set', id: mediaClip.id, patch: { gain: percentToGain(pct) } }]));
  const fadeInRef = useNumericCommit(mediaClip.fadeInF, (val) => onDispatchOps([{ op: 'set', id: mediaClip.id, patch: { fadeInF: Math.max(0, Math.min(maxFade, Math.round(val))) } }]));
  const fadeOutRef = useNumericCommit(mediaClip.fadeOutF, (val) => onDispatchOps([{ op: 'set', id: mediaClip.id, patch: { fadeOutF: Math.max(0, Math.min(maxFade, Math.round(val))) } }]));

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
  const sourceNode = mediaClip.src?.node;

  return (
    <div className="flex flex-col gap-2.5 p-3 type-caption text-foreground">
      {mediaClip.mediaKind === 'audio' && mediaClip.failed && onRetryAudio && (
        <>
          <ErrorNotice title="Audio generation failed" action={!track?.locked ? { label: 'Try again', onClick: onRetryAudio } : undefined} />
          <div className="flex items-center justify-between gap-2 rounded-sm border border-border bg-muted/50 px-2.5 py-1.5 text-muted-foreground">
            <span role="status">Audio unavailable.</span>
            {!track?.locked && (
              <button type="button" onClick={onRetryAudio} className="h-6 shrink-0 rounded-compact-control px-2 font-medium text-foreground transition-colors duration-(--duration-fast) interactive-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                Try again
              </button>
            )}
          </div>
        </>
      )}
      <h3 className="font-semibold">Playback</h3>
      {isAudioBearing && (
        <label className="flex items-center justify-between gap-2">
          <span className="text-muted-foreground">Speed</span>
          <span className="relative inline-flex">
            <select aria-label="Clip speed" value={String(mediaClip.speed)} className={`${INSPECTOR_FIELD} h-7 appearance-none pr-6`}
              onChange={(ev) => onDispatchOps([{ op: 'set', id: mediaClip.id, patch: { speed: Number(ev.currentTarget.value) } }])}>
              {SPEED_OPTIONS.map((sp) => <option key={sp} value={String(sp)}>{sp}x</option>)}
            </select>
            <span aria-hidden="true" className="pointer-events-none absolute top-1/2 right-1.5 inline-flex -translate-y-1/2 text-muted-foreground"><Icon icon={ChevronDownGlyph} size="xsm" color="inherit" /></span>
          </span>
        </label>
      )}
      {isVisual && (
        <div className="flex items-center justify-between gap-2">
          <span className="text-muted-foreground">Fit</span>
          <div role="radiogroup" aria-label="Clip fit" className="inline-flex h-7 items-center gap-0.5 rounded-sm border border-border bg-muted/60 p-0.5">
            {(['cover', 'contain'] as const).map((fitMode) => {
              const selected = mediaClip.fit === fitMode;
              return (
                <button key={fitMode} type="button" role="radio" aria-label={`Fit ${fitMode}`} aria-checked={selected} tabIndex={selected ? 0 : -1}
                  onClick={() => onDispatchOps([{ op: 'set', id: mediaClip.id, patch: { fit: fitMode } }])}
                  onKeyDown={(ev) => {
                    if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
                    ev.preventDefault();
                    const next = fitMode === 'cover' ? 'contain' : 'cover';
                    onDispatchOps([{ op: 'set', id: mediaClip.id, patch: { fit: next } }]);
                    ev.currentTarget.parentElement?.querySelector<HTMLButtonElement>(`button[aria-label="Fit ${next}"]`)?.focus();
                  }}
                  className={`h-6 cursor-pointer rounded-compact-control border px-2 type-button capitalize transition-colors duration-(--duration-fast) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                    selected ? 'border-border-strong bg-card font-medium text-foreground' : 'border-transparent text-muted-foreground interactive-surface hover:text-foreground'
                  }`}>
                  {fitMode}
                </button>
              );
            })}
          </div>
        </div>
      )}
      {isImage && (
        <label className="flex items-center justify-between gap-2">
          <span className="text-muted-foreground">Motion</span>
          <span className="relative inline-flex">
            <select aria-label="Still motion" value={mediaClip.stillMotion ?? 'none'} className={`${INSPECTOR_FIELD} h-7 appearance-none pr-6`}
              onChange={(ev) => onDispatchOps([{ op: 'set', id: mediaClip.id, patch: { stillMotion: ev.currentTarget.value as StillMotion } }])}>
              {STILL_MOTION_OPTIONS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
            </select>
            <span aria-hidden="true" className="pointer-events-none absolute top-1/2 right-1.5 inline-flex -translate-y-1/2 text-muted-foreground"><Icon icon={ChevronDownGlyph} size="xsm" color="inherit" /></span>
          </span>
        </label>
      )}
      {isAudioBearing && (
        <div className="flex items-center justify-between gap-2">
          <label htmlFor={volumeId} className="text-muted-foreground">Volume (%)</label>
          <div className="flex items-center gap-1">
            {isVideo && (
              <IconAction size="compact" label="Mute clip audio" ariaPressed={mediaClip.muteSource}
                tone={mediaClip.muteSource ? 'active' : 'default'} icon={mediaClip.muteSource ? VolumeMutedGlyph : VolumeGlyph}
                onClick={() => onDispatchOps([{ op: 'set', id: mediaClip.id, patch: { muteSource: !mediaClip.muteSource } }])} />
            )}
            <input id={volumeId} ref={gainRef} type="number" aria-label="Clip volume percent" min={0} max={398} defaultValue={gainToPercent(mediaClip.gain)}
              className={`${INSPECTOR_FIELD} h-7 w-16 text-right tabular-nums`} />
          </div>
        </div>
      )}
      <div className="grid grid-cols-2 gap-1.5">
        <label className="flex min-w-0 flex-col gap-1 text-muted-foreground">
          <span>Fade in (frames)</span>
          <input ref={fadeInRef} type="number" aria-label="Fade in frames" min={0} max={maxFade} defaultValue={mediaClip.fadeInF}
            className={`${INSPECTOR_FIELD} h-7 tabular-nums`} />
        </label>
        <label className="flex min-w-0 flex-col gap-1 text-muted-foreground">
          <span>Fade out (frames)</span>
          <input ref={fadeOutRef} type="number" aria-label="Fade out frames" min={0} max={maxFade} defaultValue={mediaClip.fadeOutF}
            className={`${INSPECTOR_FIELD} h-7 tabular-nums`} />
        </label>
      </div>
      {canTransition && (
        <TransitionMenu clip={mediaClip} prevClip={prevClip} timeline={timeline} fps={timeline.settings.fps} ripple={ripple} onDispatchOps={onDispatchOps} />
      )}
      {((sourceNode && onRevealNode) || compatibleSources.length > 0) && (
        <div className="flex flex-col gap-2 border-t border-border pt-2.5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-semibold">Source</h3>
            {sourceNode && onRevealNode && (
              <button type="button" aria-label="Reveal on canvas" onClick={() => onRevealNode(sourceNode)}
                className="inline-flex h-6 cursor-pointer items-center gap-1.5 rounded-compact-control px-2 type-button text-muted-foreground transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                <span aria-hidden="true" className="inline-flex"><Icon icon={CrosshairGlyph} size="xsm" color="inherit" /></span>
                <span>Reveal</span>
              </button>
            )}
          </div>
          {compatibleSources.length > 0 && (
            <div className="flex flex-col gap-1.5">
              <p className="flex items-center gap-1.5 text-muted-foreground">
                <span aria-hidden="true" className="inline-flex"><Icon icon={ReplaceSourceGlyph} size="xsm" color="inherit" /></span>
                <span>Replace source</span>
              </p>
              <div className="overflow-hidden rounded-card border border-border bg-card/60 shadow-inset-hairline divide-rows">
                {compatibleSources.slice(0, 12).map((item) => (
                  <button key={item.nodeId ?? item.hash} type="button" data-replace-node={item.nodeId ?? ''}
                    onClick={() => onDispatchOps(buildReplaceSourceOps({ timeline, clipId: mediaClip.id, src: item.nodeId ? { node: item.nodeId } : { hash: item.hash, ext: item.ext }, keepTrim: true }))}
                    className="flex min-h-7 w-full cursor-pointer items-center justify-between gap-2 px-2.5 py-1.5 text-left transition-colors duration-(--duration-fast) interactive-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
                    <span className="truncate font-medium text-foreground">{item.name}</span>
                    <span className="inline-flex h-5 shrink-0 items-center rounded-compact-control border border-border/60 bg-muted/55 px-1.5 type-hint normal-case tracking-normal text-muted-foreground">{item.mediaKind}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
