import { useMemo, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Icon } from '@astryxdesign/core/Icon';
import type { Editor } from '@exec-studio/core/editor';
import type { ProjectDoc } from '@exec-studio/sync';
import type { Clip, Fps, MotionClip, Timeline } from 'exec-video/model';
import { ErrorNotice } from '../../../../components/ErrorNotice.js';
import { OpenRefGlyph } from '../../../../components/icons/index.js';
import type { TimelineEditOp } from '../../../../platform/tauri/studio/timeline.js';
import type { TimelineAssetItem } from '../model/asset-items.js';
import {
  DOCK_POPOVER_WIDTH, INSPECTOR_COLUMN_WIDTH, PLAYER_COLUMN_COMPACT_WIDTH, PLAYER_COLUMN_WIDTH, RESIZE_HANDLE_HEIGHT, dockViewerWidthCss, fitViewerWidthCss,
} from '../model/layout.js';
import { extractProjectBrand } from '../model/motion-prompt.js';
import type { TimelineUiMode } from '../model/timeline-state.js';
import { DEFAULT_TRACK_PANE_HEIGHT } from '../runtime/useTrackPaneResize.js';
import { AssetsTray, type AssetsTrayProps } from './AssetsTray.js';
import { BlockGallery } from './BlockGallery.js';
import { EditToolbar, type EditTools } from './EditToolbar.js';
import PlayerSurface from './PlayerSurface.js';
import { PreviewActions } from './PreviewActions.js';
import type { StudioSceneStill } from '../../../../platform/tauri/studio/scene-still.js';
import { StoryboardPanel } from './storyboard/StoryboardPanel.js';
import { TimelineInspectorPanel } from './TimelineInspectorPanel.js';
import { ToolRail, type ToolRailActions } from './ToolRail.js';

export interface TimelineBodyProps {
  readonly projectId: string;
  readonly clientId?: string | undefined;
  readonly motionFragments?: Readonly<Record<string, string>> | undefined;
  readonly project?: ProjectDoc | null | undefined;
  readonly editor?: Editor | null | undefined;
  readonly mode: TimelineUiMode;
  readonly timeline: Timeline;
  readonly html: string | null;
  readonly planHash: string;
  readonly compileError: string | null;
  readonly preparingPreview?: boolean | undefined;
  readonly retryMotionPreview?: (() => void) | undefined;
  readonly playing: boolean;
  readonly frame: number;
  readonly fps: Fps;
  readonly muted: boolean;
  readonly surfaceVisible: boolean;
  readonly playerPoppedOut: boolean;
  readonly playerInPreviewTab?: boolean | undefined;
  readonly compact: boolean;
  readonly motionOpen?: boolean;
  readonly inspectorOpen: boolean;
  readonly assetsOpen?: boolean;
  readonly storyboardOpen?: boolean;
  readonly onCloseStoryboard?: (() => void) | undefined;
  readonly onSeek?: ((frame: number) => void) | undefined;
  readonly onRenderStill?: ((sceneId: string, revision: string, atF: number) => Promise<StudioSceneStill>) | undefined;
  readonly onCommitOps?: ((ops: readonly TimelineEditOp[]) => Promise<boolean>) | undefined;
  readonly selection: ReadonlySet<string>;
  readonly selectedTrackId: string | null;
  readonly assets: readonly TimelineAssetItem[];
  readonly generatedAudio?: AssetsTrayProps['generatedAudio'];
  readonly ripple: boolean;
  readonly onPlayerSeconds: (seconds: number) => void;
  readonly onPlayerEnded: () => void;
  readonly onPlaybackError?: (() => void) | undefined;
  readonly onPlayerReadyChange?: ((ready: boolean) => void) | undefined;
  readonly onReturnPlayer: () => void;
  readonly onCloseMotion?: () => void;
  /** The editor's track area: how tall it is, and the divider above it that resizes it. */
  readonly trackPaneHeight?: number;
  readonly onResizeTrackPane?: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly onOpenScene?: ((clip: MotionClip) => void) | undefined;
  readonly onRetryAudio?: ((clip: Clip) => void) | undefined;
  readonly onAddAsset: (item: TimelineAssetItem) => void;
  readonly onDispatchOps: (ops: readonly TimelineEditOp[]) => void;
  readonly onRevealNode?: (nodeId: string) => void;
  readonly onCompose?: ((prompt: string) => void) | undefined;
  readonly onSelectClip?: ((clipId: string) => void) | undefined;
  /** The expanded layout's edit toolbar and source rail; a layout that omits them shows neither. */
  readonly editTools?: EditTools | undefined;
  readonly toolRail?: ToolRailActions | undefined;
  readonly trackListNode: ReactNode;
}

export function TimelineBody({
  projectId, clientId, motionFragments, project = null, editor = null, mode, timeline, html, planHash, compileError, preparingPreview, retryMotionPreview, playing, frame, fps, muted,
  surfaceVisible, playerPoppedOut, playerInPreviewTab = false, compact, motionOpen = false, inspectorOpen, assetsOpen = false, storyboardOpen = false, onCloseStoryboard, onSeek, onRenderStill, onCommitOps, selection, selectedTrackId, assets, generatedAudio, ripple,
  onPlayerSeconds, onPlayerEnded, onPlaybackError, onPlayerReadyChange, onReturnPlayer, onCloseMotion, trackPaneHeight = DEFAULT_TRACK_PANE_HEIGHT, onResizeTrackPane, onOpenScene, onRetryAudio, onAddAsset, onDispatchOps, onRevealNode, onCompose, onSelectClip, editTools, toolRail, trackListNode,
}: TimelineBodyProps) {
  const brand = useMemo(() => extractProjectBrand(project, editor), [project, editor]);
  const { settings } = timeline;
  const aspectRatio = `${settings.width} / ${settings.height}`;
  const viewerCap = compact ? PLAYER_COLUMN_COMPACT_WIDTH : PLAYER_COLUMN_WIDTH;
  const playerNode = playerPoppedOut ? (
    <div data-testid="timeline-player-popped-out"
      className="flex h-full w-full flex-col items-center justify-center gap-2 rounded-sm border border-border bg-card/60 p-2 text-center select-none">
      <span className="type-micro text-muted-foreground">{playerInPreviewTab ? 'Playing in preview tab' : 'Playing in separate window'}</span>
      <Button
        variant="secondary"
        size="sm"
        label={playerInPreviewTab ? 'Show preview' : 'Bring back'}
        icon={<Icon icon={OpenRefGlyph} size="xsm" color="inherit" />}
        onClick={onReturnPlayer}
      />
    </div>
  ) : (
    <PlayerSurface
      html={html} planHash={planHash} playing={playing} frame={frame} fps={fps} muted={muted}
      preparingPreview={preparingPreview} retryMotionPreview={retryMotionPreview} surfaceVisible={surfaceVisible}
      onPlayerSeconds={onPlayerSeconds} onPlayerEnded={onPlayerEnded}
      onPlaybackError={onPlaybackError} onReadyChange={onPlayerReadyChange}
    />
  );
  const gallery = (
    <BlockGallery
      timeline={timeline} playheadFrame={frame} brand={brand} onDispatchOps={onDispatchOps} onClose={onCloseMotion} onCompose={onCompose}
    />
  );
  const storyboard = (
    <StoryboardPanel projectId={projectId} timeline={timeline} frame={frame} fps={fps} selection={selection}
      onDispatchOps={onDispatchOps} onCompose={onCompose} onClose={onCloseStoryboard} onSeek={onSeek} onRenderStill={onRenderStill} onCommitOps={onCommitOps} />
  );
  const inspector = (
    <TimelineInspectorPanel
      projectId={projectId} clientId={clientId} motionFragments={motionFragments} project={project} editor={editor} timeline={timeline} selection={selection}
      selectedTrackId={selectedTrackId} assets={assets} ripple={ripple} currentFrame={frame}
      onDispatchOps={onDispatchOps} onRevealNode={onRevealNode} onCompose={onCompose}
      onSelectClip={onSelectClip} onOpenScene={onOpenScene} onRetryAudio={onRetryAudio} onSeek={onSeek}
    />
  );
  const compileNotice = compileError && (
    <ErrorNotice title="Couldn't preview timeline" description={compileError} action={retryMotionPreview ? { label: 'Try again', onClick: retryMotionPreview } : undefined} />
  );
  const overlay = 'absolute inset-y-0 z-20 flex shadow-canvas-panel';

  if (mode === 'expanded') {
    // Panels are opt-in so the stage keeps the whole centre; the inspector also follows a selection.
    const showLeft = motionOpen || assetsOpen || storyboardOpen;
    const showInspector = inspectorOpen || (!compact && (selection.size > 0 || selectedTrackId !== null));
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="relative flex min-h-0 flex-1 items-stretch overflow-hidden border-b border-border">
          {toolRail && !compact && <ToolRail motionOpen={motionOpen} assetsOpen={assetsOpen} storyboardOpen={storyboardOpen} {...toolRail} />}
          {showLeft && (
            <div className={compact ? `${overlay} left-0` : 'flex'}>
              {storyboardOpen ? storyboard : motionOpen ? gallery : <AssetsTray projectId={projectId} assets={assets} generatedAudio={generatedAudio} previewEnabled={surfaceVisible && generatedAudio !== undefined} onAddAsset={onAddAsset} />}
            </div>
          )}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col items-center justify-center bg-canvas-floor p-3">
            <div style={{ containerType: 'size' }} className="flex h-full w-full items-center justify-center overflow-hidden">
              <div style={{ width: fitViewerWidthCss(settings.width, settings.height), aspectRatio }}>{playerNode}</div>
            </div>
            <PreviewActions frame={frame} fps={fps} onCompose={onCompose} />
            {compileNotice}
          </div>
          {showInspector && (
            <div style={{ width: `${INSPECTOR_COLUMN_WIDTH}px` }} className={`${compact ? `${overlay} right-0 bg-canvas-panel` : 'flex h-full shrink-0 flex-col'} border-l border-border`}>
              {inspector}
            </div>
          )}
        </div>
        <div style={{ height: `${trackPaneHeight}px` }} className="flex shrink-0 flex-col overflow-hidden">
          <div role="separator" aria-orientation="horizontal" aria-label="Resize timeline" style={{ height: `${RESIZE_HANDLE_HEIGHT}px` }} onPointerDown={onResizeTrackPane}
            className="relative w-full shrink-0 cursor-ns-resize bg-border/40 transition-colors duration-(--duration-fast) after:absolute after:-inset-y-2 after:inset-x-0 hover:bg-primary/40" />
          {editTools && <EditToolbar {...editTools} />}
          {trackListNode}
        </div>
      </div>
    );
  }

  return (
    <div style={{ containerType: 'size' }} className="relative flex min-h-0 flex-1 items-stretch overflow-hidden">
      {/* A monitor at the film's own shape, as tall as the dock allows and never letterboxed. */}
      <div
        data-testid="timeline-dock-viewer" data-viewer-cap={viewerCap}
        style={{ width: dockViewerWidthCss(viewerCap, settings.width, settings.height) }}
        className="flex shrink-0 flex-col justify-center border-r border-border bg-canvas-panel p-2"
      >
        <div style={{ aspectRatio }} className="w-full">{playerNode}</div>
        {compileNotice}
      </div>
      {motionOpen && <div className={compact ? `${overlay} left-0` : 'flex'}>{gallery}</div>}
      {trackListNode}
      {inspectorOpen && (
        <div
          style={{ width: `${DOCK_POPOVER_WIDTH}px` }}
          className={`${compact ? `${overlay} right-0` : 'flex shrink-0 flex-col'} h-full border-l border-border bg-canvas-panel shadow-canvas-panel`}
        >
          {inspector}
        </div>
      )}
    </div>
  );
}
