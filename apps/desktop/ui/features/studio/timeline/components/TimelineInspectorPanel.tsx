import { useId, useState, type KeyboardEvent } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import type { Editor } from '@exec-studio/core/editor';
import type { ProjectDoc } from '@exec-studio/sync';
import type { Clip, MotionClip, Timeline } from 'exec-video/model';
import { LayersGlyph, SelectionGlyph, TrackListGlyph, TuneGlyph } from '../../../../components/icons/index.js';
import type { TimelineEditOp } from '../../../../platform/tauri/studio/timeline.js';
import type { TimelineAssetItem } from '../model/asset-items.js';
import { isMotion3DClip, sameSourceGroup } from '../model/imported-composition.js';
import { parseScene3DFragment } from '../model/scene3d-ui.js';
import { CaptionInspector } from './CaptionInspector.js';
import { ClipInspector } from './ClipInspector.js';
import { ClipSelectionHeading, InspectorHeading } from './InspectorHeading.js';
import { LayersList } from './LayersList.js';
import { MotionInspector } from './MotionInspector.js';
import { ProjectInspector } from './ProjectInspector.js';
import { LazyScene3DInspector } from './Scene3DLazy.js';
import { TrackInspector } from './TrackInspector.js';

export interface TimelineInspectorPanelProps {
  readonly projectId: string;
  readonly clientId?: string | undefined;
  readonly project?: ProjectDoc | null | undefined;
  readonly editor?: Editor | null | undefined;
  readonly timeline: Timeline;
  readonly selection: ReadonlySet<string>;
  readonly selectedTrackId: string | null;
  readonly assets: readonly TimelineAssetItem[];
  readonly currentFrame?: number | undefined;
  readonly ripple: boolean;
  readonly onDispatchOps: (ops: readonly TimelineEditOp[]) => void;
  readonly onRevealNode?: (nodeId: string) => void;
  readonly onOpenScene?: ((clip: MotionClip) => void) | undefined;
  readonly onRetryAudio?: ((clip: Clip) => void) | undefined;
  readonly onCompose?: ((prompt: string) => void) | undefined;
  /** Absent where the layout cannot select, which also removes the Layers section. */
  readonly onSelectClip?: ((clipId: string) => void) | undefined;
  readonly onSeek?: ((frame: number) => void) | undefined;
  readonly motionFragments?: Readonly<Record<string, string>> | undefined;
}

type InspectorView = 'selection' | 'layers' | 'project';

function handleTabKeys(event: KeyboardEvent<HTMLDivElement>) {
  if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return;
  const tabs = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')].filter((button) => !button.disabled);
  const index = tabs.findIndex((button) => button === event.target);
  if (index < 0) return;
  const next = event.key === 'Home' ? 0
    : event.key === 'End' ? tabs.length - 1
      : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
  event.preventDefault();
  event.stopPropagation();
  tabs[next]?.focus();
  tabs[next]?.click();
}

export function TimelineInspectorPanel({
  projectId, clientId, project = null, editor = null, timeline, selection, selectedTrackId, assets, ripple,
  onDispatchOps, onRevealNode, onCompose, onOpenScene, onRetryAudio, onSelectClip, currentFrame, onSeek, motionFragments,
}: TimelineInspectorPanelProps) {
  const selectedClipId = selection.size === 1 ? [...selection][0] : undefined;
  const selectedClip = selectedClipId ? timeline.clips.find((c) => c.id === selectedClipId) : undefined;
  const lockedTracks = new Set(timeline.tracks.filter((track) => track.locked).map((track) => track.id));
  const motionGroup = selectedClip?.type === 'motion'
    ? timeline.clips.filter((clip): clip is MotionClip => clip.type === 'motion' && sameSourceGroup(clip, selectedClip))
    : undefined;
  // The host rejects edits to locked tracks, so only editable placements join the fan-out.
  const sharedMotionPeers = motionGroup?.filter((clip) => clip.id === selectedClip?.id || !lockedTracks.has(clip.track));
  const lockedPeerCount = motionGroup && sharedMotionPeers ? motionGroup.length - sharedMotionPeers.length : 0;
  const selectedTrack = timeline.tracks.find((track) => track.id === (selectedClip?.track ?? selectedTrackId));
  const selectionTarget = selectedClip ? `clip:${selectedClip.id}` : selectedTrack ? `track:${selectedTrack.id}` : null;
  const [view, setView] = useState<{ tab: InspectorView; target: string | null }>({ tab: 'selection', target: selectionTarget });
  const panelId = useId();
  const tab = view.target !== selectionTarget && selectionTarget ? 'selection' : view.tab;
  if (view.target !== selectionTarget) setView({ tab, target: selectionTarget });
  const activeView = tab === 'layers' && onSelectClip ? 'layers'
    : tab !== 'project' && selectionTarget ? 'selection' : 'project';
  const tabs = [
    { id: 'selection', label: selectedClip ? 'Clip' : selectionTarget ? 'Track' : 'Selection', icon: SelectionGlyph, disabled: !selectionTarget },
    ...(onSelectClip ? [{ id: 'layers', label: 'Layers', icon: LayersGlyph, disabled: false }] as const : []),
    { id: 'project', label: 'Project', icon: TuneGlyph, disabled: false },
  ] as const;

  return (
    <aside
      data-testid="timeline-inspector-panel"
      aria-label="Timeline inspector"
      className="flex h-full min-h-0 flex-col overflow-hidden bg-canvas-panel select-none"
    >
      <div
        role="tablist"
        aria-label="Inspector section"
        onKeyDown={handleTabKeys}
        className="flex shrink-0 items-stretch gap-1 border-b border-border px-2"
      >
        {tabs.map(({ id, label, icon: tabIcon, disabled }) => {
          const active = id === activeView;
          return (
            <button
              key={id}
              id={`${panelId}-${id}`}
              type="button"
              role="tab"
              aria-controls={panelId}
              aria-selected={active}
              tabIndex={active ? 0 : -1}
              disabled={disabled}
              onClick={() => setView({ tab: id, target: selectionTarget })}
              className={`inline-flex min-h-9 min-w-0 flex-1 cursor-pointer items-center justify-center gap-1.5 border-b-2 px-1 type-caption outline-none transition-colors duration-(--duration-fast) focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-default disabled:opacity-40 ${
                active ? 'border-primary font-medium text-foreground' : 'border-transparent text-muted-foreground enabled:hover:text-foreground'
              }`}
            >
              <span aria-hidden="true" className={active ? 'inline-flex shrink-0 text-primary' : 'inline-flex shrink-0'}>
                <Icon icon={tabIcon} size="xsm" color="inherit" />
              </span>
              {label}
            </button>
          );
        })}
      </div>

      <div
        key={activeView === 'selection' ? selectionTarget : activeView}
        id={panelId}
        role="tabpanel"
        aria-labelledby={`${panelId}-${activeView}`}
        className="quiet-scrollbar min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain"
      >
        {activeView === 'selection' && (
          selectedClip ? (
            <ClipSelectionHeading clip={selectedClip} fps={timeline.settings.fps} trackName={selectedTrack?.name} />
          ) : selectedTrack && (
            <header className="border-b border-border p-3">
              <InspectorHeading icon={TrackListGlyph} title={selectedTrack.name} detail="Timeline track" />
            </header>
          )
        )}
        {activeView === 'project' ? (
          <ProjectInspector projectId={projectId} settings={timeline.settings} onDispatchOps={onDispatchOps} />
        ) : activeView === 'layers' && onSelectClip ? (
          <LayersList timeline={timeline} selection={selection} onSelectClip={onSelectClip} />
        ) : selectedClip?.type === 'caption' ? (
          <CaptionInspector clip={selectedClip} onDispatchOps={onDispatchOps} />
        ) : selectedClip && isMotion3DClip(selectedClip) ? (
          <LazyScene3DInspector
            projectId={projectId} clientId={clientId} clip={selectedClip}
            scene={parseScene3DFragment(motionFragments?.[selectedClip.source.hash])}
            sharedPeers={sharedMotionPeers} lockedPeerCount={lockedPeerCount}
            timeline={timeline} assets={assets} project={project} editor={editor}
            onDispatchOps={onDispatchOps} onCompose={onCompose} onOpenScene={onOpenScene}
          />
        ) : selectedClip?.type === 'motion' ? (
          <MotionInspector
            clip={selectedClip} sharedPeers={sharedMotionPeers} lockedPeerCount={lockedPeerCount}
            fps={timeline.settings.fps} currentFrame={currentFrame} project={project} editor={editor}
            assets={assets} onDispatchOps={onDispatchOps} onCompose={onCompose} onOpenScene={onOpenScene} onSeek={onSeek}
          />
        ) : selectedClip ? (
          <ClipInspector
            projectId={projectId}
            clip={selectedClip}
            track={selectedTrack}
            timeline={timeline}
            assets={assets}
            ripple={ripple}
            onDispatchOps={onDispatchOps}
            onRevealNode={onRevealNode}
            onRetryAudio={onRetryAudio ? () => onRetryAudio(selectedClip) : undefined}
          />
        ) : (
          selectedTrack && <TrackInspector track={selectedTrack} onDispatchOps={onDispatchOps} />
        )}
      </div>
    </aside>
  );
}
