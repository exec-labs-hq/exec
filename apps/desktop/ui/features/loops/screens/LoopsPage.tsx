import { LoopsGridSkeleton } from '../../../components/skeletons/index.js';
import { TeamLoops } from './TeamLoops.js';
import { LoopsIndexFilters } from '../components/LoopsIndexFilters.js';
import { LoopsIndexTable } from '../components/LoopsIndexTable.js';
import { LoopsIndexToolbar } from '../components/LoopsIndexToolbar.js';
import { LoopsSchedulerHealthNote } from '../components/LoopsSchedulerHealthNote.js';
import { LoopsStartCards } from '../components/LoopsStartCards.js';
import { LoopsStartHere } from '../components/LoopsStartHere.js';
import { COLUMN, LoopsHeader, LoopsScreen } from '../components/LoopSurfaceLayout.js';
import { useLoopsPageController } from '../hooks/useLoopsPageController.js';

export interface LoopsPageProps {
  organizationId: string | null;
  /** When set, the index shows one Project's Loops and says so. */
  projectId: string | null;
  onOpenLoop: (loopId: string) => void;
  onCreateLoop: () => void;
  onDescribeLoop: () => void;
  onOpenTemplates: () => void;
  onUseTemplate: (templateId: string) => void;
  /** The Project scope stays reachable from the feature destination itself. */
  onSelectProject: (projectId: string | null) => void;
}

/** The actionable local index and the read-only team projection remain separate scopes. */
export function LoopsPage(props: LoopsPageProps): React.JSX.Element {
  const controller = useLoopsPageController(props.projectId);
  if (controller.status === 'loading' && controller.allLoops.length === 0) {
    return (
      <LoopsScreen>
        <div className={`${COLUMN} flex min-h-full flex-1 flex-col`}>
          <LoopsHeader
            title="Loops"
            subtitle="Bounded work Exec runs for a Project, on request or on a schedule."
          />
          <LoopsGridSkeleton />
        </div>
      </LoopsScreen>
    );
  }

  return (
    <LoopsScreen>
      <div className={`${COLUMN} flex min-h-full flex-1 flex-col`}>
        <LoopsHeader
          title="Loops"
          subtitle="Bounded work Exec runs for a Project, on request or on a schedule."
        />
        <LoopsSchedulerHealthNote />
        <LoopsIndexToolbar
          allCount={controller.allLoops.length}
          loopsCount={controller.loops.length}
          projectId={props.projectId}
          projects={controller.projects}
          query={controller.query}
          scope={controller.scope}
          onQueryChange={controller.setQuery}
          onScopeChange={controller.setScope}
          onSelectProject={props.onSelectProject}
        />
        {controller.scope === 'team' ? (
          <TeamLoops
            organizationId={props.organizationId}
            localLoopIds={new Set(controller.allLoops.map((loop) => loop.id))}
          />
        ) : controller.loops.length === 0 ? (
          <LoopsStartHere
            onCreateLoop={props.onCreateLoop}
            onDescribeLoop={props.onDescribeLoop}
            onOpenTemplates={props.onOpenTemplates}
            onUseTemplate={props.onUseTemplate}
          />
        ) : (
          <>
            <LoopsStartCards
              onCreateLoop={props.onCreateLoop}
              onDescribeLoop={props.onDescribeLoop}
              onOpenTemplates={props.onOpenTemplates}
            />
            <LoopsIndexFilters
              loopsCount={controller.loops.length}
              state={controller.state}
              stateCounts={controller.stateCounts}
              type={controller.type}
              typeCounts={controller.typeCounts}
              onStateChange={controller.setState}
              onTypeChange={controller.setType}
            />
            <LoopsIndexTable loops={controller.visible} onOpenLoop={props.onOpenLoop} />
          </>
        )}
      </div>
    </LoopsScreen>
  );
}
