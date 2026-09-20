import { PlanCommentsPanel } from './PlanCommentsPanel.js';
import { PlanRail } from './PlanRail.js';
import type { PlanEditorController } from '../hooks/usePlanEditorController.js';

export function PlanEditorInspector({
  controller,
}: {
  controller: PlanEditorController;
}): React.JSX.Element | null {
  const { detail } = controller;
  if (!detail) return null;

  return (
    <PlanRail
      className="h-full border-l-0 bg-transparent"
      detail={detail}
      userId={controller.userId}
      hasBinding={!!controller.binding}
      agent={controller.agent}
      review={controller.review}
      displayNameOf={controller.comments.displayNameOf}
      draft={controller.document.draft}
      headings={controller.outline.structure.headings}
      activeHeading={controller.outline.activeHeading}
      onSelectHeading={controller.outline.selectHeading}
      comments={(
        <PlanCommentsPanel
          planId={detail.plan.id}
          comments={controller.comments}
          draft={controller.document.draft}
          editorRef={controller.editorRef}
          onRequestWriting={() => controller.setDocumentMode('developer')}
          canSendToAgent={
            (controller.canBrainstorm || controller.terminalAgents.length > 0)
            && !controller.isAgentBusy
            && !controller.run.isSubmitting
          }
          onSendToAgent={controller.sendThreadToAgent}
        />
      )}
    />
  );
}
