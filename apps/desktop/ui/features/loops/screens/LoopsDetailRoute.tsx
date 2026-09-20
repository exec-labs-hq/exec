import { Button } from '@astryxdesign/core/Button';

import { LoopConfigurationPage } from './LoopConfigurationPage.js';
import { draftFromLoop, type LoopDraft } from '../model/loop-configuration.js';
import { LoopDetailPage } from './LoopDetailPage.js';
import type { Repository } from '../../../entities/workspace/model/workspace.js';
import { LoopActionConfirmations } from '../components/LoopActionConfirmations.js';
import { LoopsNotice } from '../components/LoopsNotice.js';
import type { LoopsRootController } from '../hooks/useLoopsRootController.js';
import type { LoopsRoute } from '../model/route.js';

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
        busy={controller.busy}
        onBack={() => onNavigate('loops')}
        onEdit={() => controller.setDraft(draftFromLoop(loop))}
        onTogglePause={() => controller.togglePause(loop)}
        onDelete={() => controller.setConfirmDelete(loop)}
        onOpenBoard={() => onNavigate('plans')}
      />

      <LoopActionConfirmations
        confirmDelete={controller.confirmDelete}
        onClearDelete={() => controller.setConfirmDelete(null)}
        onDelete={controller.deleteConfirmed}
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
      heading="Edit schedule"
      submitLabel="Save schedule"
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
