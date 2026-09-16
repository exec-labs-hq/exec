import { DescribeLoopDialog } from '../components/DescribeLoopDialog.js';
import { LoopsPage } from './LoopsPage.js';
import { LoopsNotice } from '../components/LoopsNotice.js';
import type { LoopsRootController } from '../hooks/useLoopsRootController.js';
import { LOOP_TEMPLATES_ROUTE, loopRoute, projectLoopsRoute } from '../model/route.js';

/** The index route retains the three existing entries into one editable draft. */
export function LoopsIndexRoute({
  projectId,
  organizationId,
  controller,
  onNavigate,
}: {
  projectId: string | null;
  organizationId: string | null;
  controller: LoopsRootController;
  onNavigate: (route: string) => void;
}): React.JSX.Element {
  return (
    <>
      <LoopsPage
        projectId={projectId}
        organizationId={organizationId}
        onSelectProject={(selected) =>
          onNavigate(selected ? projectLoopsRoute(selected) : 'loops')
        }
        onOpenLoop={(loopId) => onNavigate(loopRoute(loopId))}
        onCreateLoop={controller.createBlankDraft}
        onDescribeLoop={() => controller.setDescribing(true)}
        onOpenTemplates={() => onNavigate(LOOP_TEMPLATES_ROUTE)}
        onUseTemplate={controller.startFromTemplate}
      />
      <DescribeLoopDialog
        open={controller.describing}
        onClose={() => controller.setDescribing(false)}
        onContinue={controller.startFromSentence}
      />
      <LoopsNotice text={controller.notice ?? controller.error} onDismiss={controller.dismiss} />
    </>
  );
}
