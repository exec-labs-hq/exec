import { useCallback, useEffect, useRef, useState } from 'react';
import type { Fps, TimelineSettings } from 'exec-video/model';
import { IconAction } from '../../../../components/IconAction.js';
import {
  ChevronsRightGlyph,
  MediaLibraryGlyph,
  MinusGlyph,
  MoreGlyph,
  NewGlyph,
  OpenRefGlyph,
  PreviewTabGlyph,
  ReasoningGlyph,
  SnapGlyph,
  VolumeGlyph,
  VolumeMutedGlyph,
} from '../../../../components/icons/index.js';
import { MenuDivider, PopoverMenu, PopoverMenuRow, type MenuPosition } from '../../../../components/menu/PopoverMenu.js';
import type { PopoverPlacement } from '../model/popover-placement.js';

const MENU_WIDTH = 228;

export interface TimelineOptionsMenuProps {
  readonly placement: PopoverPlacement;
  readonly settings?: TimelineSettings | undefined;
  readonly fps: Fps;
  readonly muted: boolean;
  readonly snap: boolean;
  readonly ripple: boolean;
  readonly inspectorOpen: boolean;
  readonly assetsOpen?: boolean | undefined;
  readonly canPopOutPlayer: boolean;
  readonly playerPoppedOut: boolean;
  readonly onToggleMute: () => void;
  readonly onToggleSnap?: (() => void) | undefined;
  readonly onToggleRipple?: (() => void) | undefined;
  readonly onToggleInspector?: (() => void) | undefined;
  readonly onToggleAssets?: (() => void) | undefined;
  readonly onOpenPreview?: (() => void) | undefined;
  readonly onPopOutPlayer?: (() => void) | undefined;
  readonly onReturnPlayer?: (() => void) | undefined;
  readonly onZoomStep: (factor: number) => void;
  /** Zoom lives on the bar in a wide dock; in a narrow one it is here instead. */
  readonly zoomInMenu?: boolean | undefined;
}

/** Every secondary timeline control in one place, so the transport bar keeps only what is used constantly. */
export function TimelineOptionsMenu({
  placement, settings, fps, muted, snap, ripple, inspectorOpen, assetsOpen = false, canPopOutPlayer, playerPoppedOut,
  onToggleMute, onToggleSnap, onToggleRipple, onToggleInspector, onToggleAssets, onOpenPreview, onPopOutPlayer, onReturnPlayer, onZoomStep, zoomInMenu = true,
}: TimelineOptionsMenuProps) {
  const [target, setTarget] = useState<MenuPosition | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const close = useCallback(() => setTarget(null), []);

  useEffect(() => {
    setTarget(null);
  }, [placement]);

  const open = target !== null;
  const toggle = () => {
    if (target) {
      setTarget(null);
      return;
    }
    const box = triggerRef.current?.getBoundingClientRect();
    setTarget({
      x: (box?.right ?? MENU_WIDTH) - MENU_WIDTH,
      y: placement === 'above' ? (box?.top ?? 0) - 6 : (box?.bottom ?? 0) + 6,
    });
  };

  return (
    <div className="inline-flex">
      <IconAction
        buttonRef={triggerRef}
        size="compact"
        label="Timeline options"
        tooltip="Options"
        icon={MoreGlyph}
        tone={open ? 'active' : 'default'}
        ariaHasPopup="menu"
        ariaExpanded={open}
        onClick={toggle}
      />
      <PopoverMenu target={target} width={MENU_WIDTH} ariaLabel="Timeline options" trigger={() => triggerRef.current} onDismiss={close} placement={placement}>
        <PopoverMenuRow density="compact" icon={muted ? VolumeMutedGlyph : VolumeGlyph} label="Mute preview" checked={muted} onClick={() => { close(); onToggleMute(); }} />
        {onToggleSnap && <PopoverMenuRow density="compact" icon={SnapGlyph} label="Snap to clips" checked={snap} onClick={() => { close(); onToggleSnap(); }} />}
        {onToggleRipple && <PopoverMenuRow density="compact" icon={ChevronsRightGlyph} label="Ripple delete" checked={ripple} onClick={() => { close(); onToggleRipple(); }} />}
        <MenuDivider />
        {onToggleAssets && <PopoverMenuRow density="compact" icon={MediaLibraryGlyph} label="Media library" checked={assetsOpen} onClick={() => { close(); onToggleAssets(); }} />}
        {onToggleInspector && <PopoverMenuRow density="compact" icon={ReasoningGlyph} label="Inspector" checked={inspectorOpen} onClick={() => { close(); onToggleInspector(); }} />}
        {onOpenPreview && <PopoverMenuRow density="compact" icon={PreviewTabGlyph} label="Open preview in tab" onClick={() => { close(); onOpenPreview(); }} />}
        {canPopOutPlayer && (
          <PopoverMenuRow
            density="compact"
            icon={OpenRefGlyph}
            label={playerPoppedOut ? 'Return player to dock' : 'Pop out player'}
            onClick={() => { close(); (playerPoppedOut ? onReturnPlayer : onPopOutPlayer)?.(); }}
          />
        )}
        {zoomInMenu && (
          <>
            <MenuDivider />
            <div role="group" aria-label="Timeline zoom" className="flex items-center justify-between px-2 py-0.5 type-caption text-foreground">
              <span>Zoom</span>
              <span className="flex items-center gap-1">
                <IconAction size="compact" label="Zoom timeline out" tooltip="Zoom out" icon={MinusGlyph} onClick={() => onZoomStep(0.8)} />
                <IconAction size="compact" label="Zoom timeline in" tooltip="Zoom in" icon={NewGlyph} onClick={() => onZoomStep(1.25)} />
              </span>
            </div>
          </>
        )}
        <MenuDivider />
        <p className="px-2 py-1 type-micro text-muted-foreground tabular-nums">
          {settings ? `${settings.width}x${settings.height} - ${fps} fps` : `${fps} fps`}
        </p>
      </PopoverMenu>
    </div>
  );
}
