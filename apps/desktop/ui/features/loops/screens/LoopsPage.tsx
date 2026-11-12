import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';

import { LoopsGridSkeleton } from '../../../components/skeletons/index.js';
import { LoopsIndexTable } from '../components/LoopsIndexTable.js';
import { LoopsIndexToolbar } from '../components/LoopsIndexToolbar.js';
import { LoopsStartCards } from '../components/LoopsStartCards.js';
import { LoopsStartHere } from '../components/LoopsStartHere.js';
import { COLUMN, LoopsHeader, LoopsScreen } from '../components/LoopSurfaceLayout.js';
import { useLoopsPageController } from '../hooks/useLoopsPageController.js';

export interface LoopsPageProps {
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

/** The Loops surface owns Loops and their schedules only. */
export function LoopsPage(props: LoopsPageProps): React.JSX.Element {
  const controller = useLoopsPageController(props.projectId);
  const retry = (
    <Button
      label="Try again"
      variant="secondary"
      size="sm"
      onClick={() => void controller.refresh()}
    />
  );
  if (controller.status === 'loading' && controller.allLoops.length === 0) {
    return (
      <LoopsScreen>
        <div className={`${COLUMN} flex min-h-full flex-1 flex-col`}>
          <LoopsHeader title="Loops" subtitle="Loops run until their goal is achieved." />
          <LoopsGridSkeleton />
        </div>
      </LoopsScreen>
    );
  }
  if (controller.status === 'error' && controller.allLoops.length === 0) {
    return (
      <LoopsScreen>
        <div className={`${COLUMN} flex min-h-full flex-1 flex-col`}>
          <LoopsHeader title="Loops" subtitle="Loops run until their goal is achieved." />
          <div className="grid min-h-0 flex-1 place-items-center py-12">
            <Banner
              status="error"
              title="Couldn't load Loops."
              container="card"
              className="w-full max-w-[340px]"
              endContent={retry}
            />
          </div>
        </div>
      </LoopsScreen>
    );
  }

  return (
    <LoopsScreen>
      <div className={`${COLUMN} flex min-h-full flex-1 flex-col`}>
        <LoopsHeader title="Loops" subtitle="Loops run until their goal is achieved." />
        {controller.allLoops.length === 0 ? (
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
            {controller.status === 'error' && (
              <div className="mb-3">
                <Banner
                  status="error"
                  title="Couldn't refresh Loops."
                  description="Showing the last known Loops."
                  container="section"
                  endContent={retry}
                />
              </div>
            )}
            <LoopsIndexToolbar
              loopsCount={controller.allLoops.length}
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
