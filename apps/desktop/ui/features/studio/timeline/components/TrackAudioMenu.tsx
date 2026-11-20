import { useEffect, useRef, useState } from 'react';
import { FolderOpen, Mic, Music, Plus } from 'lucide-react';
import type { Track } from 'exec-video/model';

export type TrackAudioAction = 'music' | 'voice' | 'import';

export interface TrackAudioMenuProps {
  readonly track: Track;
  readonly iconBtnClass: string;
  readonly onAction: (track: Track, action: TrackAudioAction) => void;
}

export function TrackAudioMenu({ track, iconBtnClass, onAction }: TrackAudioMenuProps) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const el = wrapRef.current;
    const ownerDoc = el?.ownerDocument;
    if (!ownerDoc) return;
    const onPointerDown = (ev: PointerEvent) => {
      if (el && !el.contains(ev.target as Node)) setOpen(false);
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setOpen(false);
    };
    ownerDoc.addEventListener('pointerdown', onPointerDown, true);
    ownerDoc.addEventListener('keydown', onKeyDown);
    return () => {
      ownerDoc.removeEventListener('pointerdown', onPointerDown, true);
      ownerDoc.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const menuItem =
    'flex w-full items-center gap-1.5 rounded-sm px-2 py-1 text-left type-caption text-foreground transition-colors duration-(--duration-fast) hover:bg-accent';

  const trigger = (action: TrackAudioAction) => {
    setOpen(false);
    onAction(track, action);
  };

  return (
    <div ref={wrapRef} className="relative shrink-0" onClick={(ev) => ev.stopPropagation()}>
      <button
        type="button"
        aria-label={`Add audio to ${track.name}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={iconBtnClass}
      >
        <Plus size={10} />
      </button>
      {open && (
        <div
          role="menu"
          aria-label={`${track.name} audio actions`}
          className="absolute left-0 top-full z-40 mt-1 min-w-36 rounded-card border border-border-strong bg-floating-panel p-1 shadow-floating"
        >
          <button type="button" role="menuitem" data-audio-action="music" onClick={() => trigger('music')} className={menuItem}>
            <Music size={11} className="shrink-0 text-muted-foreground" />
            <span>Generate music</span>
          </button>
          <button type="button" role="menuitem" data-audio-action="voice" onClick={() => trigger('voice')} className={menuItem}>
            <Mic size={11} className="shrink-0 text-muted-foreground" />
            <span>Generate voice</span>
          </button>
          <button type="button" role="menuitem" data-audio-action="import" onClick={() => trigger('import')} className={menuItem}>
            <FolderOpen size={11} className="shrink-0 text-muted-foreground" />
            <span>Import audio</span>
          </button>
        </div>
      )}
    </div>
  );
}
