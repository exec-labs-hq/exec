import { useEffect, useRef } from 'react';
import { Captions, Copy, ExternalLink, Scissors, Trash2 } from 'lucide-react';
import type { Clip } from 'exec-video/model';

export interface ClipContextMenuProps {
  readonly clip: Clip;
  readonly x: number;
  readonly y: number;
  readonly locked: boolean;
  readonly onCaptions?: ((clip: Clip) => void) | undefined;
  readonly onSplit?: ((clip: Clip) => void) | undefined;
  readonly onDuplicate?: ((clip: Clip) => void) | undefined;
  readonly onDelete?: ((clip: Clip) => void) | undefined;
  readonly onRevealNode?: ((nodeId: string) => void) | undefined;
  readonly onClose: () => void;
}

export function canTranscribeClip(clip: Clip): boolean {
  if (clip.type !== 'media' || clip.pending || clip.failed || !clip.src) return false;
  if (clip.mediaKind === 'audio') return true;
  if (clip.mediaKind === 'video') return !clip.muteSource && clip.src.hasAudio !== false;
  return false;
}

export function ClipContextMenu({
  clip,
  x,
  y,
  locked,
  onCaptions,
  onSplit,
  onDuplicate,
  onDelete,
  onRevealNode,
  onClose,
}: ClipContextMenuProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = menuRef.current;
    const ownerDoc = el?.ownerDocument;
    if (!ownerDoc) return;
    const onPointerDown = (ev: PointerEvent) => {
      if (el && !el.contains(ev.target as Node)) onClose();
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') onClose();
    };
    ownerDoc.addEventListener('pointerdown', onPointerDown, true);
    ownerDoc.addEventListener('keydown', onKeyDown);
    return () => {
      ownerDoc.removeEventListener('pointerdown', onPointerDown, true);
      ownerDoc.removeEventListener('keydown', onKeyDown);
    };
  }, [onClose]);

  const itemClass =
    'flex w-full items-center gap-2 rounded-sm px-2 py-1 text-left type-caption text-foreground transition-colors duration-(--duration-fast) hover:bg-accent disabled:opacity-40';
  const showCaptions = canTranscribeClip(clip) && Boolean(onCaptions);
  const nodeId = clip.type === 'media' ? clip.src?.node : undefined;

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label="Clip actions"
      style={{ left: `${Math.max(8, x)}px`, top: `${Math.max(8, y)}px` }}
      onClick={(ev) => ev.stopPropagation()}
      className="fixed z-50 min-w-40 rounded-card border border-border-strong bg-floating-panel p-1 shadow-floating select-none"
    >
      {showCaptions && (
        <button
          type="button"
          role="menuitem"
          data-clip-action="captions"
          onClick={() => {
            onCaptions?.(clip);
            onClose();
          }}
          className={itemClass}
        >
          <Captions size={12} className="shrink-0 text-muted-foreground" />
          <span>Captions</span>
        </button>
      )}
      {onSplit && (
        <button
          type="button"
          role="menuitem"
          data-clip-action="split"
          disabled={locked}
          onClick={() => {
            onSplit(clip);
            onClose();
          }}
          className={itemClass}
        >
          <Scissors size={12} className="shrink-0 text-muted-foreground" />
          <span>Split at playhead</span>
        </button>
      )}
      {onDuplicate && (
        <button
          type="button"
          role="menuitem"
          data-clip-action="duplicate"
          disabled={locked}
          onClick={() => {
            onDuplicate(clip);
            onClose();
          }}
          className={itemClass}
        >
          <Copy size={12} className="shrink-0 text-muted-foreground" />
          <span>Duplicate</span>
        </button>
      )}
      {nodeId && onRevealNode && (
        <button
          type="button"
          role="menuitem"
          data-clip-action="reveal"
          onClick={() => {
            onRevealNode(nodeId);
            onClose();
          }}
          className={itemClass}
        >
          <ExternalLink size={12} className="shrink-0 text-muted-foreground" />
          <span>Reveal on canvas</span>
        </button>
      )}
      {onDelete && (
        <button
          type="button"
          role="menuitem"
          data-clip-action="delete"
          disabled={locked}
          onClick={() => {
            onDelete(clip);
            onClose();
          }}
          className={`${itemClass} text-destructive`}
        >
          <Trash2 size={12} className="shrink-0" />
          <span>Delete</span>
        </button>
      )}
    </div>
  );
}
