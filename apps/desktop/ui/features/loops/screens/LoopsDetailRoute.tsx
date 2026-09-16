import { Button } from '@astryxdesign/core/Button';

import { LoopConfigurationPage } from './LoopConfigurationPage.js';
import { draftFromLoop, type LoopDraft } from '../model/loop-configuration.js';
import { LoopDetailPage } from './LoopDetailPage.js';
import type { LoopDetailTab } from '../model/loop-detail.js';
import type { Repository } from '../../../entities/workspace/model/workspace.js';
import { LoopActionConfirmations } from '../components/LoopActionConfirmations.js';
import { LoopsNotice } from '../components/LoopsNotice.js';
import { ReportDialog } from '../components/ReportDialog.js';
import type { LoopsRootController } from '../hooks/useLoopsRootController.js';
import type { LoopsRoute } from '../model/route.js';
import { loopRoute } from '../model/route.js';

/** The Loop detail, edit state, and destructive-action recovery branches. */
export function LoopsDetailRoute({
  route,
  projects,
  controller,
  onNavigate,
}: {
  route: Extract<LoopsRoute, { kind: 'loop' }>;
  projects: Repository[];
  controller: LoopsRootController;
  onNavigate: (route: string) => void;
}): React.JSX.Element {
  const loop = controller.loop;
  if (!loop) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 px-6">
        <p className="text-[13px] text-foreground">This Loop is unavailable.</p>
        <Button
          label="Back to Loops"
          variant="secondary"
          size="sm"
          onClick={() => onNavigate('loops')}
        />
      </div>
    );
  }

  if (controller.draft) {
    return <EditLoopRoute loopDraft={controller.draft} loop={loop} projects={projects} controller={controller} />;
  }

  return (
    <>
      <LoopDetailPage
        loop={loop}
        tab={route.tab as LoopDetailTab}
        busy={controller.busy}
        onBack={() => onNavigate('loops')}
        onSelectTab={(tab) => onNavigate(loopRoute(loop.id, tab))}
        onEdit={() => controller.setDraft(draftFromLoop(loop))}
        onRunNow={() => controller.runNow(loop)}
        onTogglePause={() => controller.togglePause(loop)}
        onDelete={() => controller.setConfirmDelete(loop)}
        onOpenRun={(target) => void controller.openRun(target)}
        onOpenReport={controller.setReportRun}
        onStopRun={controller.setConfirmCancel}
        onRetryRun={controller.retryRun}
        onRetrySync={() => controller.retrySync(loop)}
        onAcknowledgeRun={controller.acknowledgeRun}
      />

      {controller.reportRun && (
        <ReportDialog run={controller.reportRun} onClose={() => controller.setReportRun(null)} />
      )}

      <LoopActionConfirmations
        confirmDelete={controller.confirmDelete}
        confirmCancel={controller.confirmCancel}
        onClearDelete={() => controller.setConfirmDelete(null)}
        onClearCancel={() => controller.setConfirmCancel(null)}
        onDelete={controller.deleteConfirmed}
        onCancel={controller.cancelConfirmed}
      />

      <LoopsNotice text={controller.notice ?? controller.error} onDismiss={controller.dismiss} />
    </>
  );
}

function EditLoopRoute({
  loopDraft,
  loop,
  projects,
  controller,
}: {
  loopDraft: LoopDraft;
  loop: NonNullable<LoopsRootController['loop']>;
  projects: Repository[];
  controller: LoopsRootController;
}): React.JSX.Element {
  return (
    <LoopConfigurationPage
      heading="Edit Loop"
      submitLabel="Save changes"
      draft={loopDraft}
      projects={projects}
      busy={controller.busy}
      error={controller.error}
      editing
      onChange={controller.setDraft}
      onCancel={() => controller.setDraft(null)}
      onSubmit={() => controller.updateLoop(loop, loopDraft)}
    />
  );
}
