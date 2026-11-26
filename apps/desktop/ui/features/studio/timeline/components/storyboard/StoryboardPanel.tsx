import { useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { EmptyStateCard } from '../../../../../components/EmptyStateCard.js';
import { IconAction } from '../../../../../components/IconAction.js';
import { OrderedListGlyph, XGlyph } from '../../../../../components/icons/index.js';
import { showErrorToast } from '../../../../../components/toast.js';
import { sceneStatus, type Fps, type StoryboardEdit, type Timeline } from 'exec-video/model';
import type { StudioSceneStill } from '../../../../../platform/tauri/studio/scene-still.js';
import type { TimelineEditOp } from '../../../../../platform/tauri/studio/timeline.js';
import { DOCK_POPOVER_WIDTH } from '../../model/layout.js';
import { DEFAULT_SCENE_FRAMES, sceneReviewFrame } from '../../model/storyboard-ui.js';
import { StoryboardSceneDetail } from './StoryboardSceneDetail.js';
import { StoryboardSceneRow } from './StoryboardSceneRow.js';

const edit = (e: StoryboardEdit): TimelineEditOp => ({ op: 'storyboard', edit: e });

/**
 * The plan for the film: scenes in order with their story beat, timing and approval. Timing comes from the linked clips once
 * they exist. Approval is bound to the version the person saw, so a changed scene reads "Changed since approval".
 */
export function StoryboardPanel({ projectId, timeline, frame, fps, selection, onDispatchOps, onCommitOps, onCompose, onClose, onSeek, onRenderStill }: {
  readonly projectId: string; readonly timeline: Timeline; readonly frame: number; readonly fps: Fps; readonly selection: ReadonlySet<string>;
  readonly onDispatchOps: (ops: readonly TimelineEditOp[]) => void;
  /** Resolves true once the edit is saved. Used when something must not happen unless the note was kept. */
  readonly onCommitOps?: ((ops: readonly TimelineEditOp[]) => Promise<boolean>) | undefined;
  readonly onCompose?: ((prompt: string) => void) | undefined; readonly onClose?: (() => void) | undefined;
  readonly onSeek?: ((frame: number) => void) | undefined;
  readonly onRenderStill?: ((sceneId: string, revision: string, atF: number) => Promise<StudioSceneStill>) | undefined;
}) {
  const scenes = timeline.storyboard?.scenes ?? [];
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [renderingId, setRenderingId] = useState<string | null>(null);
  // A response only counts for the project it was asked for, and only the newest request for a scene.
  const epoch = useRef({ projectId, request: 0 });
  useEffect(() => { epoch.current = { projectId, request: epoch.current.request + 1 }; setRenderingId(null); setSelectedId(null); }, [projectId]);
  const statuses = useMemo(() => new Map(scenes.map((s) => [s.id, sceneStatus(s, timeline)] as const)), [scenes, timeline]);
  const clipTypes = useMemo(() => new Map(timeline.clips.map((c) => [c.id, c.type] as const)), [timeline.clips]);
  const current = scenes.find((s) => s.id === selectedId) ?? scenes[0];
  const dispatch = (...edits: StoryboardEdit[]) => onDispatchOps(edits.map(edit));
  const select = (id: string) => {
    setSelectedId(id);
    const status = statuses.get(id);
    const at = status ? sceneReviewFrame(status) : null;
    if (at !== null) onSeek?.(at);
  };
  const renderStill = async (scene: (typeof scenes)[number]) => {
    const status = statuses.get(scene.id)!;
    const at = sceneReviewFrame(status);
    if (at === null || !onRenderStill || renderingId !== null) return;
    const mine = { projectId, request: ++epoch.current.request };
    epoch.current = mine;
    setRenderingId(scene.id);
    try {
      await onRenderStill(scene.id, status.revision, at);
    } catch {
      if (epoch.current === mine) showErrorToast("Couldn't render this scene. Select it again and try once more.", 'storyboard:still');
    } finally {
      if (epoch.current === mine) setRenderingId(null);
    }
  };
  const move = (from: number, to: number) => {
    const ids = scenes.map((s) => s.id);
    ids.splice(to, 0, ids.splice(from, 1)[0]!);
    dispatch({ kind: 'reorder', ids });
  };
  return (
    <aside aria-label="Storyboard" data-testid="storyboard-panel" style={{ width: `${DOCK_POPOVER_WIDTH}px` }} className="flex h-full shrink-0 flex-col border-r border-border bg-canvas-panel">
      <header className="flex h-9 shrink-0 items-center gap-2 border-b border-border px-3">
        <h2 className="min-w-0 flex-1 truncate type-caption font-semibold text-foreground">Storyboard</h2>
        <Button label="Add scene" size="sm" variant="secondary" onClick={() => dispatch({ kind: 'add', beat: 'New scene', plannedDurF: DEFAULT_SCENE_FRAMES })} />
        {onClose && <IconAction size="compact" label="Close storyboard" hasTooltip={false} icon={XGlyph} onClick={onClose} />}
      </header>
      <div className="quiet-scrollbar min-h-0 flex-1 overflow-y-auto">
        {scenes.length === 0 ? (
          <EmptyStateCard variant="compact" icon={OrderedListGlyph} title="No scenes yet" description="Add the scenes you plan to show, in order. The agent can propose them too." />
        ) : (
          <ul aria-label="Scenes" className="divide-rows">
            {scenes.map((scene, i) => (
              <StoryboardSceneRow key={scene.id} index={i} count={scenes.length} scene={scene} status={statuses.get(scene.id)!} fps={fps}
                selected={current?.id === scene.id} onSelect={() => select(scene.id)} onMove={(to) => move(i, to)}
                onApprove={() => dispatch({ kind: 'approve', id: scene.id, reviewed: statuses.get(scene.id)!.revision })} />
            ))}
          </ul>
        )}
        {current && (
          <StoryboardSceneDetail projectId={projectId} scene={current} status={statuses.get(current.id)!} fps={fps} playheadFrame={frame} selectedClipIds={[...selection]} clipTypes={clipTypes}
            onUpdate={(patch) => dispatch({ kind: 'update', id: current.id, patch })} onCompose={onCompose}
            rendering={renderingId === current.id} renderBusy={renderingId !== null}
            onRenderStill={onRenderStill ? () => renderStill(current) : undefined}
            onComment={(text) => {
              const op = edit({ kind: 'comment', id: current.id, text, reviewed: statuses.get(current.id)!.revision });
              return onCommitOps ? onCommitOps([op]) : (onDispatchOps([op]), Promise.resolve(true));
            }}
            onResolve={(feedbackId, resolved) => dispatch({ kind: 'resolve', id: current.id, feedbackId, resolved })}
            onRemove={() => { dispatch({ kind: 'remove', id: current.id }); setSelectedId(null); }} />
        )}
      </div>
    </aside>
  );
}
