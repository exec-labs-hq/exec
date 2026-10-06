import { LoopRunPage } from './LoopRunPage.js';
import { loopRoute, loopRunRoute } from '../model/route.js';
import type { LoopsRootController } from '../hooks/useLoopsRootController.js';
import type { LoopsRootProps } from '../model/loops-root-props.js';
import { LoopsDetailRoute } from './LoopsDetailRoute.js';
import { LoopsIndexRoute } from './LoopsIndexRoute.js';
import { LoopsNewRoute } from './LoopsNewRoute.js';
import { LoopsTemplatesRoute } from './LoopsTemplatesRoute.js';

/** Route rendering stays presentational; state and native actions stay in the controller. */
export function LoopsRootRoutes({
  route,
  projects,
  controller,
  onNavigate,
  onOpenWorkspace, workspaceThreads, onOpenPlan,
}: Pick<LoopsRootProps, 'route' | 'projects' | 'onNavigate' | 'onOpenWorkspace' | 'workspaceThreads' | 'onOpenPlan'> & {
  controller: LoopsRootController;
}): React.JSX.Element {
  if (route.kind === 'run') {
    return <LoopRunPage loopId={route.loopId} runId={route.runId} onBack={() => onNavigate(loopRoute(route.loopId))} onOpenRun={(loopId, runId) => onNavigate(loopRunRoute(loopId, runId))} onOpenWorkspace={onOpenWorkspace ?? ((threadId) => onNavigate(`thread:${threadId}`))} />;
  }
  if (route.kind === 'templates') {
    return <LoopsTemplatesRoute controller={controller} onNavigate={onNavigate} />;
  }

  if (route.kind === 'index') {
    return (
      <LoopsIndexRoute
        projectId={route.projectId}
        controller={controller}
        onNavigate={onNavigate}
      />
    );
  }

  if (route.kind === 'new') {
    return (
      <LoopsNewRoute
        projects={projects}
        controller={controller}
        onNavigate={onNavigate}
      />
    );
  }

  return (
    <LoopsDetailRoute
      route={route}
      projects={projects}
      controller={controller}
      onNavigate={onNavigate}
      onOpenWorkspace={onOpenWorkspace}
      workspaceThreads={workspaceThreads} onOpenPlan={onOpenPlan}
    />
  );
}
