import { useEffect, useRef, useState } from 'react';
import { ErrorNotice } from '../../../../components/ErrorNotice.js';
import { IconAction } from '../../../../components/IconAction.js';
import { LoadingIndicator } from '../../../../components/LoadingIndicator.js';
import {
  NextFrameGlyph, PauseGlyph, PlayGlyph, PreviousFrameGlyph, VolumeGlyph, VolumeMutedGlyph,
} from '../../../../components/icons/index.js';
import { on } from '../../../../platform/tauri/events.js';
import { studioPopoutEmitPlayhead } from '../../../../platform/tauri/studio/popout.js';
import type { PlayerPopoutPayload } from '../../runtime/popout-payload.js';
import { formatDurationReadout } from '../model/time-format.js';
import { DEFAULT_PX_PER_FRAME } from '../model/zoom.js';
import type { ReadOnlyTimelineReplica } from '../runtime/useReadOnlyTimelineReplica.js';
import { usePlayhead } from '../runtime/usePlayhead.js';
import { useTimeline } from '../runtime/useTimeline.js';
import { useTimelineKeys } from '../runtime/useTimelineKeys.js';
import PlayerSurface from './PlayerSurface.js';

export interface PlayerStageProps {
  readonly payload: PlayerPopoutPayload;
  readonly replica: ReadOnlyTimelineReplica;
  readonly isVisible?: boolean;
}

/**
 * A read-only player for one canvas's timeline: the video, transport and a playhead that follows the
 * editor. The pop-out window and the preview tab are both this stage; they differ only in their frame.
 */
export default function PlayerStage({ payload, replica, isVisible = true }: PlayerStageProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [muted, setMuted] = useState(false);
  const [playerReady, setPlayerReady] = useState(true);
  const { clientId, project, ready, error } = replica;
  const { timeline, durationF, compiled, compileError, preparingPreview, retryMotionPreview, refreshLeases } = useTimeline(payload.projectId, clientId, project);
  const fps = timeline.settings.fps;
  const toEditor = (frame: number, playing: boolean, request?: true) => {
    void studioPopoutEmitPlayhead('console', {
      projectId: payload.projectId, frame, playing, muted, source: 'popout', ...(request ? { request } : {}),
    }).catch(() => {});
  };

  const playhead = usePlayhead({
    fps,
    durationF,
    pxPerFrame: DEFAULT_PX_PER_FRAME,
    playerReady,
    visible: isVisible,
    onPlayerSeek: (frame) => toEditor(frame, false),
    onPlayerPlayChange: (playing, frame) => toEditor(frame, playing),
  });

  useEffect(() => { if (!isVisible) playhead.pause(); }, [isVisible, playhead.pause]);

  useTimelineKeys({
    containerRef,
    enabled: isVisible,
    onTogglePlay: playhead.togglePlay,
    onStepFrames: playhead.stepFrames,
    onShuttle: playhead.shuttle,
    onSeekBoundary: (e) => playhead.seek(e === 'start' ? 0 : durationF),
  });

  useEffect(() => {
    let alive = true;
    let stop: (() => void) | undefined;
    void on('studio://player-playhead', (ev) => {
      if (!alive || ev.projectId !== payload.projectId || ev.source !== 'console') return;
      if (ev.muted !== undefined) setMuted(ev.muted);
      playhead.applyRemote(ev.frame, ev.playing);
    }).then((unlisten) => (alive ? (stop = unlisten) : unlisten()), () => {});
    return () => { alive = false; stop?.(); };
  }, [payload.projectId, playhead.applyRemote]);
  // A viewer that opens mid-cut asks the editor where it is, instead of starting at zero.
  const askedRef = useRef(false);
  useEffect(() => {
    if (!ready || askedRef.current) return;
    askedRef.current = true;
    toEditor(0, false, true);
  });

  return (
    <div
      ref={containerRef}
      tabIndex={0}
      data-testid="timeline-player-stage"
      data-timeline-focus-root="true"
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-canvas-floor text-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      <div className="flex min-h-0 flex-1 items-center justify-center p-4">
        {error ? (
          <>
            <ErrorNotice title={error} />
            <span className="type-caption text-muted-foreground">Preview unavailable.</span>
          </>
        ) : !ready ? (
          <LoadingIndicator label="Loading preview…" size="sm" className="type-caption text-muted-foreground" />
        ) : (
          <div className="flex h-full w-full items-center justify-center">
            <PlayerSurface
              html={compiled?.html ?? null} planHash={compiled?.planHash ?? 'empty'}
              playing={isVisible && playhead.playing && playhead.rate === 1} frame={playhead.frame}
              fps={fps} muted={muted} preparingPreview={preparingPreview} retryMotionPreview={retryMotionPreview} surfaceVisible={isVisible}
              onPlayerSeconds={playhead.syncFromPlayerSeconds} onPlayerEnded={playhead.pause}
              onReadyChange={setPlayerReady} onPlaybackError={refreshLeases}
            />
          </div>
        )}
      </div>
      {compileError && <ErrorNotice title={compileError} action={retryMotionPreview ? { label: 'Try again', onClick: retryMotionPreview } : undefined} />}
      <footer className="flex h-9 shrink-0 items-center justify-between border-t border-border bg-canvas-panel px-3 select-none">
        <div className="flex items-center gap-1">
          <IconAction size="compact" label="Previous frame" icon={PreviousFrameGlyph} onClick={() => playhead.stepFrames(-1)} />
          <IconAction
            size="compact"
            tone={playhead.playing ? 'primary' : 'default'}
            className={playhead.playing ? '' : 'bg-muted/70 text-foreground'}
            label={playhead.playing ? 'Pause' : 'Play'}
            icon={playhead.playing ? PauseGlyph : PlayGlyph}
            onClick={playhead.togglePlay}
          />
          <IconAction size="compact" label="Next frame" icon={NextFrameGlyph} onClick={() => playhead.stepFrames(1)} />
          <IconAction
            size="compact"
            tone={muted ? 'active' : 'default'}
            label={muted ? 'Unmute preview' : 'Mute preview'}
            ariaPressed={muted}
            icon={muted ? VolumeMutedGlyph : VolumeGlyph}
            onClick={() => setMuted((v) => !v)}
          />
        </div>
        <span className="type-caption text-foreground tabular-nums">{formatDurationReadout(playhead.frame, durationF, fps)}</span>
      </footer>
    </div>
  );
}
