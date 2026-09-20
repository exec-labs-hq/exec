import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const directory = dirname(fileURLToPath(import.meta.url));
const read = (path: string): string => readFileSync(resolve(directory, path), 'utf8');
const composition = read('../ConsoleRouteContent.tsx');
const routeRegion = read('../ConsoleFeatureRoutes.tsx');
const loops = read('../../../../features/loops/screens/LoopsRouteScreen.tsx');
const notifications = read('../../../../features/notifications/screens/NotificationsRouteScreen.tsx');
const plans = read('../../../../features/goals/screens/PlansRouteScreen.tsx');
const memory = read('../../../../features/memory/screens/MemoryRouteScreen.tsx');

test('feature route composition keeps outer sections, mount conditions, and root actions stable', () => {
  for (const feature of ['loops', 'notifications', 'goals', 'memory']) {
    expect(composition).toContain(`features/${feature}/public.js`);
  }
  expect(composition).not.toContain('../../../console/');
  expect(composition).toContain('<LoopsRouteScreen {...loops} />');
  expect(composition).toContain('<NotificationsRouteScreen {...notifications} />');
  expect(composition).toContain('<PlansRouteScreen {...plans} />');
  expect(composition).toContain('<MemoryRouteScreen {...memory} />');

  expect(loops).toContain('hidden={!route}');
  expect(loops).toContain('{route ? <LoopsRoot route={route} {...props} /> : null}');
  expect(notifications).toContain('hidden={!active}');
  expect(notifications).toContain('{active ? renderPage() : null}');
  expect(plans).toContain('hidden={!route}');
  expect(plans).toContain("route?.kind === 'plans'");
  expect(plans).toContain("route?.kind === 'archived-plan'");
  expect(memory).toContain('hidden={!visible}');
  expect(memory).toContain('memoryActive ?');
  expect(memory).toContain('<MemoryPage />');

  expect(routeRegion).toContain("from './ConsoleRouteContent.js'");
  expect(routeRegion).toContain("from '../../../features/notifications/public.js'");
  expect(routeRegion).toContain("from '../../../features/goals/public.js'");
  expect(routeRegion).not.toContain("from '../../../console/");
  expect(routeRegion).toContain('<ConsoleRouteContent');
  expect(routeRegion).toContain('route: conversation.route,');
  expect(routeRegion).toContain("active: route === 'notifications',");
  expect(routeRegion).toContain('route: routeState.cadenceRoute,');
  expect(routeRegion).toContain('void plans.openPlanInWorkspace(planId).catch((error: unknown) => {');
  expect(routeRegion).toContain('shell.setRepositoryFlowError(errorMessage(error));');
  expect(routeRegion).toContain("memoryActive: route === 'memory',");
});
