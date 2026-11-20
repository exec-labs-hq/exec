import { useState } from 'react';
import type { Editor } from '@exec-studio/core/editor';
import type { ProjectDoc } from '@exec-studio/sync';
import type { Timeline } from 'exec-video/model';
import type { TimelineEditOp } from '../../../../platform/tauri/studio/timeline.js';
import type { TimelineAssetItem } from '../model/asset-items.js';
import { CaptionInspector } from './CaptionInspector.js';
import { ClipInspector } from './ClipInspector.js';
import { MotionInspector } from './MotionInspector.js';
import { ProjectInspector } from './ProjectInspector.js';
import { TrackInspector } from './TrackInspector.js';

export interface TimelineInspectorPanelProps {
  readonly projectId: string;
  readonly project?: ProjectDoc | null | undefined;
  readonly editor?: Editor | null | undefined;
  readonly timeline: Timeline;
  readonly selection: ReadonlySet<string>;
  readonly selectedTrackId: string | null;
  readonly assets: readonly TimelineAssetItem[];
  readonly ripple: boolean;
  readonly onDispatchOps: (ops: readonly TimelineEditOp[]) => void;
  readonly onRevealNode?: (nodeId: string) => void;
  readonly onCompose?: ((prompt: string) => void) | undefined;
}

export function TimelineInspectorPanel({
  projectId,
  project = null,
  editor = null,
  timeline,
  selection,
  selectedTrackId,
  assets,
  ripple,
  onDispatchOps,
  onRevealNode,
  onCompose,
}: TimelineInspectorPanelProps) {
  const [tab, setTab] = useState<'selection' | 'project'>('selection');

  const selectedClipId = selection.size === 1 ? [...selection][0] : undefined;
  const selectedClip = selectedClipId ? timeline.clips.find((c) => c.id === selectedClipId) : undefined;
  const selectedTrack = selectedClip
    ? timeline.tracks.find((t) => t.id === selectedClip.track)
    : selectedTrackId
      ? timeline.tracks.find((t) => t.id === selectedTrackId)
      : undefined;

  const hasSelectionTarget = Boolean(selectedClip || (selectedTrackId && selectedTrack));
  const activeView = tab === 'project' || !hasSelectionTarget ? 'project' : 'selection';

  return (
    <aside
      data-testid="timeline-inspector-panel"
      aria-label="Timeline inspector"
      className="flex h-full min-h-0 flex-col overflow-hidden bg-canvas-panel select-none"
    >
      <div className="flex shrink-0 items-center justify-between border-b border-border px-2.5 py-1.5">
        <div role="tablist" aria-label="Inspector section" className="grid flex-1 grid-cols-2 gap-0.5 rounded-sm bg-muted p-0.5">
          <button
            type="button"
            role="tab"
            aria-selected={activeView === 'selection'}
            disabled={!hasSelectionTarget}
            onClick={() => setTab('selection')}
            className={`rounded-compact-control py-0.5 text-center type-micro transition-colors duration-(--duration-fast) disabled:opacity-40 ${
              activeView === 'selection' ? 'bg-control font-medium text-foreground' : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            {selectedClip ? 'Clip' : 'Track'}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeView === 'project'}
            onClick={() => setTab('project')}
            className={`rounded-compact-control py-0.5 text-center type-micro transition-colors duration-(--duration-fast) ${
              activeView === 'project' ? 'bg-control font-medium text-foreground' : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            Project
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {activeView === 'project' ? (
          <ProjectInspector projectId={projectId} settings={timeline.settings} onDispatchOps={onDispatchOps} />
        ) : selectedClip?.type === 'caption' ? (
          <CaptionInspector clip={selectedClip} onDispatchOps={onDispatchOps} />
        ) : selectedClip?.type === 'motion' ? (
          <MotionInspector
            clip={selectedClip}
            project={project}
            editor={editor}
            assets={assets}
            onDispatchOps={onDispatchOps}
            onCompose={onCompose}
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
          />
        ) : selectedTrack ? (
          <TrackInspector track={selectedTrack} onDispatchOps={onDispatchOps} />
        ) : (
          <ProjectInspector projectId={projectId} settings={timeline.settings} onDispatchOps={onDispatchOps} />
        )}
      </div>
    </aside>
  );
}
