import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { ArrowLeft, Pause, Play, SkipBack, SkipForward, Volume2, VolumeX } from 'lucide-react';
import { on } from '../../../../platform/tauri/events.js';
import { studioPopoutEmitPlayhead } from '../../../../platform/tauri/studio/popout.js';
import {
  isWindowFullscreen,
  onWindowResized,
  startWindowDragging,
  toggleWindowMaximize,
} from '../../../../platform/tauri/window.js';
import type { PlayerPopoutPayload } from '../../runtime/popout-payload.js';
import { formatDurationReadout } from '../model/time-format.js';
import { DEFAULT_PX_PER_FRAME } from '../model/zoom.js';
import { useReadOnlyTimelineReplica } from '../runtime/usePlayerPopoutSync.js';
import { usePlayhead } from '../runtime/usePlayhead.js';
import { useTimeline } from '../runtime/useTimeline.js';
import { useTimelineKeys } from '../runtime/useTimelineKeys.js';
import PlayerSurface from './PlayerSurface.js';

export interface PlayerPopoutProps {
  readonly payload: PlayerPopoutPayload;
}

export default function PlayerPopout({ payload }: PlayerPopoutProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [muted, setMuted] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const { clientId, project, ready, error, closeAndReturn } = useReadOnlyTimelineReplica(payload);
  const { timeline, durationF, compiled, compileError } = useTimeline(payload.projectId, clientId, project);
  const fps = timeline.settings.fps;

  useEffect(() => {
    let alive = true;
    let stopResize: (() => void) | undefined;
    void isWindowFullscreen().then((val) => { if (alive) setFullscreen(val); }).catch(() => {});
    void onWindowResized(() => {
      void isWindowFullscreen().then((val) => { if (alive) setFullscreen(val); }).catch(() => {});
    }).then((unlisten) => (alive ? (stopResize = unlisten) : unlisten()), () => {});
    return () => { alive = false; stopResize?.(); };
  }, []);

  const playhead = usePlayhead({
    fps,
    durationF,
    pxPerFrame: DEFAULT_PX_PER_FRAME,
    onPlayerSeek: (nextFrame) => {
      void studioPopoutEmitPlayhead('console', { projectId: payload.projectId, frame: nextFrame, playing: false, muted, source: 'popout' }).catch(() => {});
    },
    onPlayerPlayChange: (isPlaying, nextFrame) => {
      void studioPopoutEmitPlayhead('console', { projectId: payload.projectId, frame: nextFrame, playing: isPlaying, muted, source: 'popout' }).catch(() => {});
    },
  });

  useTimelineKeys({
    containerRef,
    enabled: true,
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
      playhead.seek(ev.frame);
      if (ev.playing) playhead.play(); else playhead.pause();
    }).then((unlisten) => (alive ? (stop = unlisten) : unlisten()), () => {});
    return () => { alive = false; stop?.(); };
  }, [payload.projectId, playhead.pause, playhead.play, playhead.seek]);

  const handleHeaderMouseDown = useCallback((event: ReactMouseEvent<HTMLElement>) => {
    if (event.button !== 0 || (event.target as HTMLElement | null)?.closest('button')) return;
    if (event.detail === 2) void toggleWindowMaximize();
    else void startWindowDragging();
  }, []);

  const btnClass =
    'inline-flex h-7 w-7 items-center justify-center rounded-sm text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-accent hover:text-foreground focus-visible:ring-1 focus-visible:ring-primary focus-visible:outline-none';

  return (
    <div
      ref={containerRef}
      tabIndex={0}
      data-testid="timeline-player-popout"
      data-timeline-focus-root="true"
      className="col-span-full flex h-full w-full min-h-0 flex-col overflow-hidden bg-canvas-floor text-foreground outline-none"
    >
      <header
        data-tauri-drag-region
        onMouseDown={handleHeaderMouseDown}
        className={`flex h-9 shrink-0 items-center justify-between border-b border-border bg-sidebar pr-3 select-none ${fullscreen ? 'pl-2' : 'pl-20'}`}
      >
        <button type="button" aria-label="Return to workspace" title="Return to workspace" onClick={() => void closeAndReturn()} className={btnClass}>
          <ArrowLeft size={14} />
        </button>
        <span className="truncate type-caption font-medium text-muted-foreground">{payload.title}</span>
        <span className="w-7" />
      </header>

      <div className="flex min-h-0 flex-1 items-center justify-center p-4">
        {error ? (
          <p role="alert" className="type-caption text-destructive">{error}</p>
        ) : !ready ? (
          <p className="type-caption text-muted-foreground">Loading preview...</p>
        ) : (
          <div className="flex h-full w-full items-center justify-center">
            <PlayerSurface
              html={compiled?.html ?? null} planHash={compiled?.planHash ?? 'empty'}
              playing={playhead.playing && playhead.rate === 1} frame={playhead.frame}
              fps={fps} muted={muted} surfaceVisible
              onPlayerSeconds={playhead.syncFromPlayerSeconds} onPlayerEnded={playhead.pause}
            />
          </div>
        )}
      </div>
      {compileError && <p role="alert" className="px-3 pb-1 type-micro text-destructive">{compileError}</p>}
      <footer className="flex h-9 shrink-0 items-center justify-between border-t border-border bg-canvas-panel px-3 select-none">
        <div className="flex items-center gap-1">
          <button type="button" aria-label="Previous frame" onClick={() => playhead.stepFrames(-1)} className={btnClass}><SkipBack size={13} /></button>
          <button type="button" aria-label={playhead.playing ? 'Pause' : 'Play'} onClick={playhead.togglePlay}
            className="inline-flex h-7 w-7 items-center justify-center rounded-sm bg-control text-foreground transition-colors duration-(--duration-fast) hover:bg-accent focus-visible:ring-1 focus-visible:ring-primary focus-visible:outline-none">
            {playhead.playing ? <Pause size={13} /> : <Play size={13} />}
          </button>
          <button type="button" aria-label="Next frame" onClick={() => playhead.stepFrames(1)} className={btnClass}><SkipForward size={13} /></button>
          <button type="button" aria-label={muted ? 'Unmute preview' : 'Mute preview'} aria-pressed={muted} onClick={() => setMuted((v) => !v)} className={btnClass}>
            {muted ? <VolumeX size={13} /> : <Volume2 size={13} />}
          </button>
        </div>
        <span className="type-caption text-foreground tabular-nums">{formatDurationReadout(playhead.frame, durationF, fps)}</span>
      </footer>
    </div>
  );
}
