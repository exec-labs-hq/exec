import { LoopsGridSkeleton } from '../../../components/skeletons/index.js';
import { LoopsIndexTable } from '../components/LoopsIndexTable.js';
import { LoopsIndexToolbar } from '../components/LoopsIndexToolbar.js';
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

/** The Loops surface owns local recurring Goal definitions only. */
export function LoopsPage(props: LoopsPageProps): React.JSX.Element {
  const controller = useLoopsPageController(props.projectId);
  if (controller.status === 'loading' && controller.allLoops.length === 0) {
    return (
      <LoopsScreen>
        <div className={`${COLUMN} flex min-h-full flex-1 flex-col`}>
          <LoopsHeader
            title="Loop"
            subtitle="Recurring Goal definitions for work Exec should start on a loop."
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
          title="Loop"
          subtitle="Recurring Goal definitions for work Exec should start on a loop."
        />
        {controller.loops.length === 0 ? (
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
            <LoopsIndexToolbar
              loopsCount={controller.loops.length}
              projectId={props.projectId}
              projects={controller.projects}
              query={controller.query}
              onQueryChange={controller.setQuery}
              onSelectProject={props.onSelectProject}
            />
            <LoopsIndexTable loops={controller.visible} onOpenLoop={props.onOpenLoop} />
          </>
        )}
      </div>
    </LoopsScreen>
  );
}
