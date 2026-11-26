import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Icon, type IconType } from '@astryxdesign/core/Icon';
import type { Track, TrackKind } from 'exec-video/model';
import {
  CheckGlyph,
  ForgetGlyph,
  FolderOpenGlyph,
  LockGlyph,
  MicGlyph,
  MusicGlyph,
  SoundEffectGlyph,
  UnlockGlyph,
  VolumeGlyph,
  VolumeMutedGlyph,
} from '../../../../components/icons/index.js';
import { MenuDivider, PopoverMenuRow } from '../../../../components/menu/PopoverMenu.js';

export type TrackAudioAction = 'music' | 'voice' | 'import';

export const MIN_DB = -60;
export const MAX_DB = 12;
const SUPPORTS_GAIN: Readonly<Partial<Record<TrackKind, true>>> = { video: true, music: true, voice: true, sfx: true };
const AUDIO_TRACK_KINDS: Readonly<Partial<Record<TrackKind, true>>> = { music: true, voice: true, sfx: true };
const GAP_PX = 8;
const EDGE_PX = 8;

export interface TrackPopoverProps {
  readonly track: Track;
  readonly anchorRef: RefObject<HTMLElement | null>;
  readonly icon: ReactNode;
  readonly onClose: () => void;
  readonly onToggleMute?: ((track: Track) => void) | undefined;
  readonly onToggleLock?: ((track: Track) => void) | undefined;
  readonly onToggleDuck?: ((track: Track) => void) | undefined;
  readonly onGainCommit?: ((trackId: string, gainDb: number) => void) | undefined;
  readonly onTrackAudioAction?: ((track: Track, action: TrackAudioAction) => void) | undefined;
  readonly onRemoveTrack?: ((trackId: string) => void) | undefined;
  readonly hasClips?: boolean;
}

function Row({ icon, label, pressed, onClick, action, ...rest }: {
  readonly icon: IconType; readonly label: string; readonly pressed?: boolean; readonly onClick: () => void; readonly 'aria-label'?: string; readonly action?: TrackAudioAction;
}) {
  return (
    <button
      type="button" role={pressed === undefined ? 'menuitem' : 'menuitemcheckbox'} aria-checked={pressed} aria-label={rest['aria-label']} data-audio-action={action}
      onClick={onClick}
      className={`flex h-7 w-full cursor-pointer items-center gap-2 rounded-sm px-2 text-left type-caption text-foreground interactive-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${pressed ? 'bg-muted/60' : ''}`}
    >
      <span className={`shrink-0 ${pressed ? 'text-primary' : 'text-muted-foreground'}`}>
        <Icon icon={icon} size="xsm" color="inherit" />
      </span>
      <span className="flex-1 truncate">{label}</span>
      {pressed && (
        <span aria-hidden className="shrink-0 text-primary">
          <Icon icon={CheckGlyph} size="xsm" color="inherit" />
        </span>
      )}
    </button>
  );
}

export function TrackPopover({
  track, anchorRef, icon, onClose, onToggleMute, onToggleLock, onToggleDuck, onGainCommit, onTrackAudioAction, onRemoveTrack, hasClips,
}: TrackPopoverProps) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const [draftDb, setDraftDb] = useState(track.gainDb);
  useEffect(() => setDraftDb(track.gainDb), [track.gainDb]);
  useEffect(() => {
    if (pos) panelRef.current?.querySelector<HTMLElement>('[role^="menuitem"]:not([disabled])')?.focus();
  }, [pos]);

  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    const panel = panelRef.current;
    const view = anchor?.ownerDocument.defaultView;
    if (!anchor || !panel || !view) return;
    const a = anchor.getBoundingClientRect();
    const maxLeft = view.innerWidth - panel.offsetWidth - EDGE_PX;
    const maxTop = view.innerHeight - panel.offsetHeight - EDGE_PX;
    setPos({
      left: Math.max(EDGE_PX, Math.min(a.right + GAP_PX, maxLeft)),
      top: Math.max(EDGE_PX, Math.min(a.top, maxTop)),
    });
  }, [anchorRef]);

  useEffect(() => {
    const doc = anchorRef.current?.ownerDocument;
    const view = doc?.defaultView;
    if (!doc) return;
    const outside = (target: EventTarget | null) =>
      target instanceof Node && !panelRef.current?.contains(target) && !anchorRef.current?.contains(target);
    const onPointerDown = (ev: PointerEvent) => { if (outside(ev.target)) onClose(); };
    const onKeyDown = (ev: KeyboardEvent) => { if (ev.key === 'Escape') { ev.stopPropagation(); onClose(); anchorRef.current?.focus(); } };
    const onScroll = (ev: Event) => { if (outside(ev.target)) onClose(); };
    doc.addEventListener('pointerdown', onPointerDown, true);
    doc.addEventListener('keydown', onKeyDown, true);
    doc.addEventListener('scroll', onScroll, true);
    view?.addEventListener('resize', onClose);
    return () => {
      doc.removeEventListener('pointerdown', onPointerDown, true);
      doc.removeEventListener('keydown', onKeyDown, true);
      doc.removeEventListener('scroll', onScroll, true);
      view?.removeEventListener('resize', onClose);
    };
  }, [anchorRef, onClose]);

  const body = anchorRef.current?.ownerDocument.body;
  if (!body) return null;
  const isAudio = Boolean(AUDIO_TRACK_KINDS[track.kind] && !track.locked && onTrackAudioAction);
  const removeBlocked = track.locked ? 'Unlock the track first.' : hasClips ? 'Move or remove its clips first.' : null;
  const commitGain = () => { if (draftDb !== track.gainDb) onGainCommit?.(track.id, draftDb); };
  const handleMenuKeyDown = (ev: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(ev.key) || !panelRef.current) return;
    const items = Array.from(panelRef.current.querySelectorAll<HTMLElement>('[role^="menuitem"]:not([disabled]), input[type="range"]:not([disabled])'));
    if (items.length === 0) return;
    ev.preventDefault();
    ev.stopPropagation();
    const idx = items.indexOf(panelRef.current.ownerDocument.activeElement as HTMLElement);
    if (ev.key === 'Home') items[0]?.focus();
    else if (ev.key === 'End') items.at(-1)?.focus();
    else if (ev.key === 'ArrowDown') items[(idx + 1 + items.length) % items.length]?.focus();
    else items[(idx - 1 + items.length) % items.length]?.focus();
  };

  return createPortal(
    <div
      ref={panelRef} role="menu" aria-label={`${track.name} track`}
      style={pos ? { left: `${pos.left}px`, top: `${pos.top}px` } : { visibility: 'hidden' }}
      onClick={(ev) => ev.stopPropagation()} onKeyDown={handleMenuKeyDown}
      className="fixed z-50 w-60 rounded-card border border-border-strong bg-floating-panel p-1.5 text-foreground shadow-floating select-none"
    >
      <div className="flex items-center gap-2 px-2 pt-1 pb-2">
        {icon}
        <span className="min-w-0 flex-1 truncate type-caption font-medium">{track.name}</span>
        {track.name.toLowerCase() !== track.kind && <span className="type-micro text-muted-foreground capitalize">{track.kind}</span>}
      </div>
      <Row icon={track.muted ? VolumeMutedGlyph : VolumeGlyph} label="Mute" aria-label={track.muted ? `Unmute ${track.name}` : `Mute ${track.name}`}
        pressed={track.muted} onClick={() => onToggleMute?.(track)} />
      <Row icon={track.locked ? LockGlyph : UnlockGlyph} label="Lock" aria-label={track.locked ? `Unlock ${track.name}` : `Lock ${track.name}`}
        pressed={track.locked} onClick={() => onToggleLock?.(track)} />
      {track.kind === 'music' && onToggleDuck && (
        <Row icon={SoundEffectGlyph} label="Duck under voice" aria-label="Duck music under voice" pressed={Boolean(track.duck)} onClick={() => onToggleDuck(track)} />
      )}
      {SUPPORTS_GAIN[track.kind] && onGainCommit && (
        <label className="flex items-center gap-2 px-2 py-1">
          <span className="type-caption text-muted-foreground">Volume</span>
          <input
            type="range" aria-label={`${track.name} gain`} min={MIN_DB} max={MAX_DB} step={1} value={draftDb}
            onChange={(ev) => setDraftDb(Number(ev.target.value))} onPointerUp={commitGain} onKeyUp={commitGain} onBlur={commitGain}
            className="h-6 min-w-0 flex-1 cursor-pointer appearance-none rounded-pill bg-transparent outline-none focus-visible:ring-2 focus-visible:ring-ring/70 [&::-webkit-slider-runnable-track]:h-1 [&::-webkit-slider-runnable-track]:rounded-pill [&::-webkit-slider-runnable-track]:bg-muted [&::-webkit-slider-thumb]:-mt-1 [&::-webkit-slider-thumb]:size-3 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-pill [&::-webkit-slider-thumb]:bg-foreground [&::-webkit-slider-thumb]:shadow-floating"
          />
          <span className="w-11 text-right type-micro text-muted-foreground tabular-nums">{draftDb > 0 ? '+' : ''}{draftDb} dB</span>
        </label>
      )}
      {isAudio && (
        <>
          <div role="separator" className="-mx-1.5 my-1 border-t border-border" />
          <Row icon={MusicGlyph} label="Generate music" action="music" onClick={() => { onClose(); onTrackAudioAction?.(track, 'music'); }} />
          <Row icon={MicGlyph} label="Generate voice" action="voice" onClick={() => { onClose(); onTrackAudioAction?.(track, 'voice'); }} />
          <Row icon={FolderOpenGlyph} label="Import audio" action="import" onClick={() => { onClose(); onTrackAudioAction?.(track, 'import'); }} />
        </>
      )}
      {onRemoveTrack && (
        <>
          <MenuDivider />
          <PopoverMenuRow label="Delete track" icon={ForgetGlyph} destructive density="compact" disabled={removeBlocked !== null}
            onClick={() => { onClose(); onRemoveTrack(track.id); }} />
          {removeBlocked && <p className="px-2 py-1 type-hint normal-case tracking-normal text-muted-foreground">{removeBlocked}</p>}
        </>
      )}
    </div>,
    body,
  );
}
