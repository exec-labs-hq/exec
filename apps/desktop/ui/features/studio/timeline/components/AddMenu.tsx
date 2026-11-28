import { useCallback, useEffect, useRef, useState } from 'react';
import { Icon, type IconType } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { FolderOpenGlyph, LayersGlyph, MicGlyph, MotionGlyph, MusicGlyph, NewGlyph, ShapeGlyph, VideoEditorGlyph } from '../../../../components/icons/index.js';
import { PopoverMenu, type MenuPosition } from '../../../../components/menu/PopoverMenu.js';
import type { PopoverPlacement } from '../model/popover-placement.js';
import { TRACK_TINT } from '../model/track-tint.js';
import { TrackPicker, type TrackCreation } from './TrackPicker.js';

export interface AddMenuProps {
  readonly placement: PopoverPlacement;
  /** Icon only, for a narrow dock. */
  readonly compact: boolean;
  readonly motionOpen: boolean;
  readonly onAddScene?: (() => void) | undefined;
  readonly onAddScene3D?: (() => void) | undefined;
  readonly onToggleMotion?: (() => void) | undefined;
  readonly onGenerateAudio?: ((kind: 'music' | 'voice') => void) | undefined;
  readonly onImportMedia?: (() => void) | undefined;
  readonly trackCreation?: TrackCreation | undefined;
}

interface Tile {
  readonly label: string;
  readonly hint: string;
  readonly icon: IconType;
  readonly onSelect: (() => void) | undefined;
  readonly checked?: boolean;
  readonly opensTrackPicker?: boolean;
  readonly testId?: string;
}

/**
 * The one place to put something on the cut, laid out like the canvas Tools panel: each kind is a tile in the
 * same hue as the lanes, so the panel and the cut read as one surface.
 */
export function AddMenu({ placement, compact, motionOpen, onAddScene, onAddScene3D, onToggleMotion, onGenerateAudio, onImportMedia, trackCreation }: AddMenuProps) {
  const [target, setTarget] = useState<MenuPosition | null>(null);
  const [chooseTrack, setChooseTrack] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const close = useCallback(() => { setTarget(null); setChooseTrack(false); }, []);

  useEffect(() => {
    close();
  }, [close, placement]);

  const tiles: readonly Tile[] = [
    { label: 'Scene', hint: 'Editable layers', icon: VideoEditorGlyph, onSelect: onAddScene },
    { label: '3D scene', hint: 'Camera and depth', icon: ShapeGlyph, onSelect: onAddScene3D, testId: 'add-3d-scene-tile' },
    { label: 'Motion', hint: 'Titles and cards', icon: MotionGlyph, onSelect: onToggleMotion, checked: motionOpen },
    { label: 'Music', hint: 'Generate a score', icon: MusicGlyph, onSelect: onGenerateAudio && (() => onGenerateAudio('music')) },
    { label: 'Voice', hint: 'Narration', icon: MicGlyph, onSelect: onGenerateAudio && (() => onGenerateAudio('voice')) },
    { label: 'Media', hint: 'From your Mac', icon: FolderOpenGlyph, onSelect: onImportMedia },
    { label: 'Track', hint: 'Add an empty track', icon: LayersGlyph, opensTrackPicker: true, onSelect: trackCreation && (() => setChooseTrack(true)) },
  ];
  const available = tiles.filter((t) => t.onSelect);
  if (available.length === 0) return null;

  const open = target !== null;
  const toggle = () => {
    if (target) {
      close();
      return;
    }
    const box = triggerRef.current?.getBoundingClientRect();
    setTarget({
      x: box?.left ?? 8,
      y: placement === 'above' ? (box?.top ?? 0) - 6 : (box?.bottom ?? 0) + 6,
    });
  };

  const triggerButton = (
    <button
      ref={triggerRef}
      type="button"
      aria-label="Add to cut"
      aria-haspopup="menu"
      aria-expanded={open}
      onClick={toggle}
      className={`inline-flex h-7 shrink-0 cursor-pointer items-center justify-center gap-1 rounded-sm border border-border type-caption font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${compact ? 'w-7' : 'px-2'} ${open ? 'bg-muted text-foreground' : 'text-foreground interactive-surface'}`}
    >
      <Icon icon={NewGlyph} size="xsm" color="inherit" />
      {!compact && <span>Add</span>}
    </button>
  );

  return (
    <div className="inline-flex">
      {compact ? <Tooltip content="Add to cut" hasHoverIndication={false}>{triggerButton}</Tooltip> : triggerButton}
      {chooseTrack && trackCreation ? (
        <TrackPicker target={target} trackCreation={trackCreation} trigger={() => triggerRef.current}
          onDismiss={close} onBack={() => setChooseTrack(false)} placement={placement} />
      ) : <PopoverMenu key="content" target={target} width={284} ariaLabel="Add to cut" trigger={() => triggerRef.current} onDismiss={close} placement={placement}>
        <div className="grid grid-cols-2 gap-1">
          {available.map((item) => (
            <button
              key={item.label}
              type="button"
              role={item.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
              aria-checked={item.checked}
              aria-label={item.label}
              data-testid={item.testId}
              aria-haspopup={item.opensTrackPicker ? 'menu' : undefined}
              onClick={() => { if (!item.opensTrackPicker) close(); item.onSelect?.(); }}
              className={`flex cursor-pointer items-center gap-2 rounded-sm p-1.5 text-left interactive-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${item.checked ? 'bg-muted' : ''}`}
            >
              <span aria-hidden className={`grid size-7 shrink-0 place-items-center rounded-sm ${TRACK_TINT.tile}`}>
                <Icon icon={item.icon} size="xsm" color="inherit" />
              </span>
              <span className="flex min-w-0 flex-col">
                <span className="truncate type-caption font-medium text-foreground">{item.label}</span>
                <span className="truncate type-micro text-muted-foreground">{item.hint}</span>
              </span>
            </button>
          ))}
        </div>
      </PopoverMenu>}
    </div>
  );
}
