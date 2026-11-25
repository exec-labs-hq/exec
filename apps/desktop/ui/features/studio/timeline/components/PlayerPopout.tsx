import { useCallback, useEffect, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { IconAction } from '../../../../components/IconAction.js';
import { BackGlyph } from '../../../../components/icons/index.js';
import {
  isWindowFullscreen,
  onWindowResized,
  startWindowDragging,
  toggleWindowMaximize,
} from '../../../../platform/tauri/window.js';
import type { PlayerPopoutPayload } from '../../runtime/popout-payload.js';
import { useReadOnlyTimelineReplica } from '../runtime/useReadOnlyTimelineReplica.js';
import PlayerStage from './PlayerStage.js';

export interface PlayerPopoutProps {
  readonly payload: PlayerPopoutPayload;
}

/** The player in its own window: a drag-region header with a way back, around the shared stage. */
export default function PlayerPopout({ payload }: PlayerPopoutProps) {
  const [fullscreen, setFullscreen] = useState(false);
  const replica = useReadOnlyTimelineReplica(payload, true);

  useEffect(() => {
    let alive = true;
    let stopResize: (() => void) | undefined;
    void isWindowFullscreen().then((val) => { if (alive) setFullscreen(val); }).catch(() => {});
    void onWindowResized(() => {
      void isWindowFullscreen().then((val) => { if (alive) setFullscreen(val); }).catch(() => {});
    }).then((unlisten) => (alive ? (stopResize = unlisten) : unlisten()), () => {});
    return () => { alive = false; stopResize?.(); };
  }, []);

  const handleHeaderMouseDown = useCallback((event: ReactMouseEvent<HTMLElement>) => {
    if (event.button !== 0 || (event.target as HTMLElement | null)?.closest('button')) return;
    if (event.detail === 2) void toggleWindowMaximize();
    else void startWindowDragging();
  }, []);

  return (
    <div
      data-testid="timeline-player-popout"
      className="col-span-full flex h-full w-full min-h-0 flex-col overflow-hidden bg-canvas-floor text-foreground"
    >
      <header
        data-tauri-drag-region
        onMouseDown={handleHeaderMouseDown}
        className={`flex h-9 shrink-0 items-center justify-between border-b border-border bg-sidebar pr-3 select-none ${fullscreen ? 'pl-2' : 'pl-20'}`}
      >
        <IconAction size="compact" label="Return to workspace" icon={BackGlyph} onClick={() => void replica.closeAndReturn()} />
        <span className="truncate type-caption font-medium text-muted-foreground">{payload.title}</span>
        <span className="w-6" />
      </header>
      <PlayerStage payload={payload} replica={replica} />
    </div>
  );
}
