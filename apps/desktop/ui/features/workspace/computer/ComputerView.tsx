import React, { useState } from 'react';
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
  const [streamError, setStreamError] = useState(false);

  return (
    <div
      ref={surface.containerRef}
      className="group relative flex size-full min-h-0 min-w-0 items-center justify-center overflow-hidden bg-background select-none"
    >
      {/* Live macOS Desktop Mirror */}
      {!streamError ? (
        <img
          src={surface.currentFrameUrl || surface.streamUrl}
          alt="Computer Screen Mirror"
          className="size-full object-contain"
          onError={() => setStreamError(true)}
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
        />
      )}

      {/* Manual Control Active Banner */}
      {surface.takenOver && (
        <div className="absolute bottom-4 left-1/2 -translate-x-1/2 z-20 flex items-center gap-2 rounded-full border border-border/80 bg-card/95 px-3.5 py-1.5 text-[11px] font-medium text-foreground shadow-floating backdrop-blur-md">
          <span className="size-2 rounded-full bg-primary animate-pulse" />
          <span>Manual control active - window is on your screen</span>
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
