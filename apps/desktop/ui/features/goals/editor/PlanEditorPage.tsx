import { createPortal } from 'react-dom';
import { PlanEditorCanvas } from './components/PlanEditorCanvas.js';
import { PlanEditorFailure } from './components/PlanEditorFailure.js';
import { PlanEditorInspector } from './components/PlanEditorInspector.js';
import { PlanRunModal } from './components/PlanRunModal.js';
import { usePlanEditorController } from './hooks/usePlanEditorController.js';
import type { PlanEditorPageProps } from './model/contracts.js';
import { PlanSkeleton } from '../screens/PlanSkeleton.js';

/** Final Plan Canvas composition root. Native and document writes remain in hooks. */
export function PlanEditorPage(props: PlanEditorPageProps): React.JSX.Element {
  const controller = usePlanEditorController(props);

  if (controller.failure) {
    return <PlanEditorFailure
      message={controller.failure}
      onRetry={() => (controller.detail ? controller.document.retryLoad() : void controller.reload())}
    />;
  }
  if (!controller.detail) return <PlanSkeleton />;

  const inspector = <PlanEditorInspector controller={controller} />;
  return (
    <>
      <main className="flex h-full min-h-0 flex-col">
        <PlanEditorCanvas controller={controller} />
      </main>
      {props.inspectorHost ? createPortal(inspector, props.inspectorHost) : null}
      <PlanRunModal
        open={controller.run.open}
        hasAgentSelection={controller.run.hasAgentSelection}
        canPrepareImplementation={controller.publish.canPrepareImplementation}
        isSubmitting={controller.run.isSubmitting}
        error={controller.run.error}
        onClose={controller.run.close}
        onConfigureAgent={controller.run.configureAgent}
        onSubmit={controller.run.submit}
      />
    </>
  );
}
