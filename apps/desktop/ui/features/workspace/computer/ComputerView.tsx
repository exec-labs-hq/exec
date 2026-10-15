import React from 'react';
import { Icon } from '@astryxdesign/core/Icon';

import { TakeOverGlyph } from '../../../components/icons/index.js';
import type { ComputerWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';
import { ComputerCursorOverlay } from './components/ComputerCursorOverlay.js';
import { TakeOverHoverButton } from './components/TakeOverHoverButton.js';
import { useComputerSurface } from './runtime/useComputerSurface.js';

interface ComputerViewProps {
  tab: ComputerWorkspaceTab;
}

/**
 * Live computer screen mirror view.
 *
 * Occupies 100% of the split tab's width and height. Zero header chrome.
 * Renders the live desktop mirror with an animated custom agent cursor and
 * an unobtrusive "Take Over" action button that reveals on hover.
 */
export function ComputerView({ tab }: ComputerViewProps): React.JSX.Element {
  const surface = useComputerSurface({
    initialStreamUrl: tab.streamUrl,
    targetApp: tab.targetApp,
    initialAgentName: tab.agentName,
  });
  // Only frames that already loaded are shown, so a missed frame never blanks the mirror.
  const frameUrl = surface.currentFrameUrl;

  return (
    <div
      ref={surface.containerRef}
      className="group relative flex size-full min-h-0 min-w-0 items-center justify-center overflow-hidden bg-background select-none"
    >
      {/* Live macOS Desktop Mirror */}
      {frameUrl ? (
        <img
          src={frameUrl}
          alt="Computer Screen Mirror"
          className={`size-full object-contain transition-opacity duration-(--duration-medium) ${surface.takenOver ? 'opacity-40' : ''}`}
        />
      ) : (
        <div className="flex size-full flex-col items-center justify-center p-6 text-center">
          <div className="size-8 rounded-full border-2 border-primary/40 border-t-primary animate-spin" />
          <p className="mt-3 text-[12px] text-muted-foreground">
            Connecting to live display...
          </p>
        </div>
      )}

      {/* Custom Agent Vector Cursor & Action Ripples */}
      {!surface.takenOver && (
        <ComputerCursorOverlay
          cursor={surface.cursor}
          containerWidth={surface.containerSize.width}
          containerHeight={surface.containerSize.height}
          display={surface.display}
        />
      )}

      {surface.controlError && (
        <p role="alert" className="absolute top-4 right-4 left-4 z-20 rounded-card border border-border bg-card p-3 text-sm text-foreground shadow-floating">
          {surface.controlError}
        </p>
      )}

      {/* Manual Control Active Banner */}
      {surface.takenOver && (
        <div className="absolute bottom-4 left-1/2 z-20 flex -translate-x-1/2 items-center gap-2 rounded-pill border border-border bg-card/90 py-1.5 pr-3 pl-2.5 text-[12px] leading-4 whitespace-nowrap shadow-floating backdrop-blur-md">
          <Icon icon={TakeOverGlyph} size="xsm" color="inherit" />
          <span className="font-medium text-foreground">{surface.controlError ? 'Check app control' : 'You have control'}</span>
          <span className="text-muted-foreground">{surface.controlError ? 'Check the app window before continuing' : surface.targetApp ? `${surface.targetApp} is on your screen` : 'The app is on your screen'}</span>
        </div>
      )}

      {/* Foreground Hover "Take Over" / "Return to Sandbox" Button */}
      <TakeOverHoverButton
        onTakeOver={surface.takeOver}
        onReturnToSandbox={surface.returnToSandbox}
        takenOver={surface.takenOver}
      />
    </div>
  );
}
