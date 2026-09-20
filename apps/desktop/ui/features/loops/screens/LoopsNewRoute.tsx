import { LoopConfigurationDrawer } from '../components/LoopConfigurationDrawer.js';
import { emptyDraft } from '../model/loop-configuration.js';
import { LoopsPage } from './LoopsPage.js';
import type { Repository } from '../../../entities/workspace/model/workspace.js';
import { LoopsNotice } from '../components/LoopsNotice.js';
import type { LoopsRootController } from '../hooks/useLoopsRootController.js';
import { loopRoute, projectLoopsRoute } from '../model/route.js';

/** New Loop remains a drawer over the index so its destination stays visible. */
export function LoopsNewRoute({
  projects,
  organizationId,
  controller,
  onNavigate,
}: {
  projects: Repository[];
  organizationId: string | null;
  controller: LoopsRootController;
  onNavigate: (route: string) => void;
}): React.JSX.Element {
  const current = controller.draft ?? emptyDraft(projects[0]?.id ?? '');

  return (
    <div className="relative h-full min-h-0 overflow-hidden">
      <div className="h-full" aria-hidden="true" inert>
        <LoopsPage
          projectId={null}
          organizationId={organizationId}
          onSelectProject={(selected) =>
            onNavigate(selected ? projectLoopsRoute(selected) : 'loops')
          }
          onOpenLoop={(loopId) => onNavigate(loopRoute(loopId))}
          onCreateLoop={() => undefined}
          onDescribeLoop={() => undefined}
          onOpenTemplates={() => undefined}
          onUseTemplate={() => undefined}
        />
      </div>
      <LoopConfigurationDrawer
        heading="New schedule"
        submitLabel="Create schedule"
        draft={current}
        projects={projects}
        busy={controller.busy}
        error={controller.error}
        onChange={controller.setDraft}
        onCancel={() => {
          controller.setDraft(null);
          onNavigate('loops');
        }}
        onSubmit={() => controller.createLoop(current)}
      />
      <LoopsNotice text={controller.notice ?? controller.error} onDismiss={controller.dismiss} />
    </div>
  );
}
