import { useMemo } from 'react';
import type { PreviewWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';
import type { PlayerPopoutPayload } from '../../runtime/popout-payload.js';
import { useReadOnlyTimelineReplica } from '../runtime/useReadOnlyTimelineReplica.js';
import PlayerStage from './PlayerStage.js';

export interface PreviewTabProps {
  readonly tab: PreviewWorkspaceTab;
  readonly isVisible?: boolean;
}

/**
 * A canvas's video preview as a workspace tab. It plays a read-only copy of the timeline and follows
 * the editor's playhead; the tab strip's own detach moves it to a window, so it needs no frame here.
 */
export default function PreviewTab({ tab, isVisible = true }: PreviewTabProps) {
  const { projectId, threadId, slug, title, draft } = tab;
  const payload = useMemo<PlayerPopoutPayload>(
    () => ({ projectId, view: 'player', accountKey: '', threadId, slug, title, ...(draft ? { draft: true } : {}) }),
    [projectId, threadId, slug, title, draft],
  );
  const replica = useReadOnlyTimelineReplica(payload, false);
  return (
    <div data-testid="timeline-preview-tab" className="flex h-full min-h-0 w-full flex-col">
      <PlayerStage payload={payload} replica={replica} isVisible={isVisible} />
    </div>
  );
}
