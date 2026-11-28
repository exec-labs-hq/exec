import { useMemo } from 'react';
import type { Clip, Fps, MotionClip } from 'exec-video/model';
import {
  CaptionsGlyph,
  CopyGlyph,
  ForgetGlyph,
  NextFrameGlyph,
  OpenRefGlyph,
  OpenSceneGlyph,
  PreviousFrameGlyph,
  ReopenThreadGlyph,
  SelectionGlyph,
  SplitClipGlyph,
} from '../../../../components/icons/index.js';
import { MenuDivider, PopoverMenu, PopoverMenuRow } from '../../../../components/menu/PopoverMenu.js';
import { canOpenComposition } from '../model/imported-composition.js';
import { canCutClipAtFrame } from '../model/ops-helpers.js';
import { formatFrameSeconds } from '../model/time-format.js';

export interface ClipContextMenuProps {
  readonly clip: Clip;
  readonly x: number;
  readonly y: number;
  readonly locked: boolean;
  readonly anchor?: HTMLElement;
  readonly onSelectRange?: (() => void) | undefined;
  readonly range?: {
    onSplit?: (() => void) | undefined;
    onDelete?: (() => void) | undefined;
    onExit: () => void;
  } | undefined;
  readonly cut?: {
    readonly frame: number;
    readonly fps: Fps;
    readonly atPointer: boolean;
    readonly onCut: (action: 'split' | 'start' | 'end') => void;
  } | undefined;
  readonly onRetryAudio?: ((clip: Clip) => void) | undefined;
  readonly onCaptions?: ((clip: Clip) => void) | undefined;
  readonly onOpenScene?: ((clip: MotionClip) => void) | undefined;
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
  clip, x, y, locked, anchor, cut, range, onSelectRange, onRetryAudio, onCaptions, onOpenScene, onDuplicate, onDelete, onRevealNode, onClose,
}: ClipContextMenuProps) {
  const target = useMemo(() => ({ x, y }), [x, y]);
  const showRetry = Boolean(clip.type === 'media' && clip.mediaKind === 'audio' && clip.failed && onRetryAudio);
  const showScene = Boolean(canOpenComposition(clip) && onOpenScene);
  const showCaptions = canTranscribeClip(clip) && Boolean(onCaptions);
  const nodeId = clip.type === 'media' ? clip.src?.node : undefined;
  const showReveal = Boolean(nodeId && onRevealNode);
  const hasUpperActions = showRetry || showScene || showCaptions || Boolean(cut) || Boolean(onDuplicate) || showReveal;
  const canCut = Boolean(cut && !locked && canCutClipAtFrame(clip, cut.frame));
  const run = (action: () => void) => {
    action();
    onClose();
    anchor?.focus({ preventScroll: true });
  };

  if (range) return (
    <PopoverMenu target={target} width={224} ariaLabel="Clip actions" trigger={() => anchor ?? null} onDismiss={onClose}>
      <PopoverMenuRow density="compact" icon={SplitClipGlyph} label="Split range" disabled={!range.onSplit} onClick={() => run(() => range.onSplit?.())} />
      <PopoverMenuRow density="compact" icon={SelectionGlyph} label="Exit range tool" onClick={() => run(range.onExit)} />
      <MenuDivider />
      <PopoverMenuRow density="compact" icon={ForgetGlyph} label="Delete range" destructive disabled={!range.onDelete} onClick={() => run(() => range.onDelete?.())} />
    </PopoverMenu>
  );

  return (
    <PopoverMenu target={target} width={224} ariaLabel="Clip actions" trigger={() => anchor ?? null} onDismiss={onClose}>
      {onSelectRange && <PopoverMenuRow density="compact" icon={SelectionGlyph} label="Select range" onClick={() => run(onSelectRange)} />}
      {cut && (
        <>
          <p className="px-2 py-1 type-hint normal-case tracking-normal text-muted-foreground tabular-nums">
            {cut.atPointer ? 'Cut point' : 'Playhead'} {formatFrameSeconds(cut.frame, cut.fps)}
          </p>
          <PopoverMenuRow density="compact" icon={SplitClipGlyph} label={cut.atPointer ? 'Split here' : 'Split at playhead'}
            dataClipAction="split" disabled={!canCut} onClick={() => run(() => cut.onCut('split'))} />
          {clip.type === 'media' && (
            <>
              <PopoverMenuRow density="compact" icon={PreviousFrameGlyph} label={cut.atPointer ? 'Trim start here' : 'Trim start to playhead'}
                dataClipAction="trim-start" disabled={!canCut} onClick={() => run(() => cut.onCut('start'))} />
              <PopoverMenuRow density="compact" icon={NextFrameGlyph} label={cut.atPointer ? 'Trim end here' : 'Trim end to playhead'}
                dataClipAction="trim-end" disabled={!canCut} onClick={() => run(() => cut.onCut('end'))} />
            </>
          )}
          <MenuDivider />
        </>
      )}
      {showRetry && (
        <PopoverMenuRow
          density="compact"
          icon={ReopenThreadGlyph}
          label="Try again"
          dataClipAction="retry"
          disabled={locked}
          onClick={() => { onRetryAudio?.(clip); onClose(); }}
        />
      )}
      {canOpenComposition(clip) && onOpenScene && (
        <PopoverMenuRow
          density="compact"
          icon={OpenSceneGlyph}
          label={clip.source.ext === 'motion3d' ? 'Open 3D scene' : clip.scene ? 'Open scene' : 'Open composition'}
          dataClipAction="open-scene"
          onClick={() => { onOpenScene(clip); onClose(); }}
        />
      )}
      {showCaptions && (
        <PopoverMenuRow
          density="compact"
          icon={CaptionsGlyph}
          label="Captions"
          dataClipAction="captions"
          onClick={() => { onCaptions?.(clip); onClose(); }}
        />
      )}
      {onDuplicate && (
        <PopoverMenuRow
          density="compact"
          icon={CopyGlyph}
          label="Duplicate"
          dataClipAction="duplicate"
          disabled={locked}
          onClick={() => { onDuplicate(clip); onClose(); }}
        />
      )}
      {nodeId && onRevealNode && (
        <PopoverMenuRow
          density="compact"
          icon={OpenRefGlyph}
          label="Reveal on canvas"
          dataClipAction="reveal"
          onClick={() => { onRevealNode(nodeId); onClose(); }}
        />
      )}
      {hasUpperActions && onDelete && <MenuDivider />}
      {onDelete && (
        <PopoverMenuRow
          density="compact"
          icon={ForgetGlyph}
          label="Delete"
          dataClipAction="delete"
          destructive
          disabled={locked}
          onClick={() => { onDelete(clip); onClose(); }}
        />
      )}
    </PopoverMenu>
  );
}
