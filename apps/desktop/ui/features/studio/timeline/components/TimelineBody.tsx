import type { ReactNode } from 'react';
import { ExternalLink } from 'lucide-react';
import type { Fps, Timeline } from 'exec-video/model';
import type { TimelineEditOp } from '../../../../platform/tauri/studio/timeline.js';
import type { TimelineAssetItem } from '../model/asset-items.js';
import { DOCK_POPOVER_WIDTH, INSPECTOR_COLUMN_WIDTH, PLAYER_COLUMN_WIDTH } from '../model/layout.js';
import type { TimelineUiMode } from '../model/timeline-state.js';
import { AssetsTray } from './AssetsTray.js';
import PlayerSurface from './PlayerSurface.js';
import { TimelineInspectorPanel } from './TimelineInspectorPanel.js';

export interface TimelineBodyProps {
  readonly projectId: string;
  readonly mode: TimelineUiMode;
  readonly timeline: Timeline;
  readonly html: string | null;
  readonly planHash: string;
  readonly compileError: string | null;
  readonly playing: boolean;
  readonly frame: number;
  readonly fps: Fps;
  readonly muted: boolean;
  readonly surfaceVisible: boolean;
  readonly playerPoppedOut: boolean;
  readonly inspectorOpen: boolean;
  readonly selection: ReadonlySet<string>;
  readonly selectedTrackId: string | null;
  readonly assets: readonly TimelineAssetItem[];
  readonly ripple: boolean;
  readonly onPlayerSeconds: (seconds: number) => void;
  readonly onPlayerEnded: () => void;
  readonly onReturnPlayer: () => void;
  readonly onAddAsset: (item: TimelineAssetItem) => void;
  readonly onDispatchOps: (ops: readonly TimelineEditOp[]) => void;
  readonly onRevealNode?: (nodeId: string) => void;
  readonly trackListNode: ReactNode;
}

export function TimelineBody({
  projectId, mode, timeline, html, planHash, compileError, playing, frame, fps, muted,
  surfaceVisible, playerPoppedOut, inspectorOpen, selection, selectedTrackId, assets, ripple,
  onPlayerSeconds, onPlayerEnded, onReturnPlayer, onAddAsset, onDispatchOps, onRevealNode, trackListNode,
}: TimelineBodyProps) {
  const playerNode = playerPoppedOut ? (
    <div
      data-testid="timeline-player-popped-out"
      className="flex h-full w-full flex-col items-center justify-center gap-1.5 rounded-sm border border-border bg-secondary p-2 text-center select-none"
    >
      <span className="type-micro text-muted-foreground">Playing in separate window</span>
      <button
        type="button"
        onClick={onReturnPlayer}
        className="inline-flex items-center gap-1 rounded-compact-control border border-border bg-control px-2 py-0.5 type-micro text-foreground hover:bg-accent"
      >
        <ExternalLink size={10} />
        <span>Bring back</span>
      </button>
    </div>
  ) : (
    <PlayerSurface
      html={html}
      planHash={planHash}
      playing={playing}
      frame={frame}
      fps={fps}
      muted={muted}
      surfaceVisible={surfaceVisible}
      onPlayerSeconds={onPlayerSeconds}
      onPlayerEnded={onPlayerEnded}
    />
  );

  if (mode === 'expanded') {
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="flex min-h-0 flex-1 items-stretch overflow-hidden border-b border-border">
          <AssetsTray projectId={projectId} assets={assets} onAddAsset={onAddAsset} />
          <div className="flex min-h-0 min-w-0 flex-1 flex-col items-center justify-center bg-canvas-floor p-3">
            <div className="flex h-full w-full items-center justify-center overflow-hidden">
              {playerNode}
            </div>
            {compileError && <p role="alert" className="mt-1 truncate type-caption text-destructive">{compileError}</p>}
          </div>
          <div style={{ width: `${INSPECTOR_COLUMN_WIDTH}px` }} className="flex h-full shrink-0 flex-col border-l border-border">
            <TimelineInspectorPanel
              projectId={projectId} timeline={timeline} selection={selection}
              selectedTrackId={selectedTrackId} assets={assets} ripple={ripple}
              onDispatchOps={onDispatchOps} onRevealNode={onRevealNode}
            />
          </div>
        </div>
        <div className="flex h-56 shrink-0 flex-col overflow-hidden">
          {trackListNode}
        </div>
      </div>
    );
  }

  return (
    <div className="relative flex min-h-0 flex-1 items-stretch overflow-hidden">
      <div style={{ width: `${PLAYER_COLUMN_WIDTH}px` }} className="flex shrink-0 flex-col justify-center border-r border-border bg-canvas-panel p-2">
        {playerNode}
        {compileError && <p role="alert" className="mt-1 truncate type-caption text-destructive">{compileError}</p>}
      </div>
      {trackListNode}
      {inspectorOpen && (
        <div
          style={{ width: `${DOCK_POPOVER_WIDTH}px` }}
          className="flex h-full shrink-0 flex-col border-l border-border bg-canvas-panel shadow-canvas-panel"
        >
          <TimelineInspectorPanel
            projectId={projectId} timeline={timeline} selection={selection}
            selectedTrackId={selectedTrackId} assets={assets} ripple={ripple}
            onDispatchOps={onDispatchOps} onRevealNode={onRevealNode}
          />
        </div>
      )}
    </div>
  );
}
