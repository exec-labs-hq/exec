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
  organizationId,
  controller,
  onNavigate,
}: Pick<LoopsRootProps, 'route' | 'projects' | 'organizationId' | 'onNavigate'> & {
  controller: LoopsRootController;
}): React.JSX.Element {
  if (route.kind === 'templates') {
    return <LoopsTemplatesRoute controller={controller} onNavigate={onNavigate} />;
  }

  if (route.kind === 'index') {
    return (
      <LoopsIndexRoute
        projectId={route.projectId}
        organizationId={organizationId}
        controller={controller}
        onNavigate={onNavigate}
      />
    );
  }

  if (route.kind === 'new') {
    return (
      <LoopsNewRoute
        projects={projects}
        organizationId={organizationId}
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
    />
  );
}
