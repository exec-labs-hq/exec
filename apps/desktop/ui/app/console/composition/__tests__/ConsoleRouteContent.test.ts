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
const plans = read('../../../../features/plans/screens/PlansRouteScreen.tsx');

test('feature route composition keeps outer sections, mount conditions, and root actions stable', () => {
  for (const feature of ['loops', 'notifications', 'plans']) {
    expect(composition).toContain(`features/${feature}/public.js`);
  }
  expect(composition).not.toContain('../../../console/');
  expect(composition).toContain('<LoopsRouteScreen {...loops} />');
  expect(composition).toContain('<NotificationsRouteScreen {...notifications} />');
  expect(composition).toContain('<PlansRouteScreen {...plans} />');

  expect(loops).toContain('hidden={!route}');
  expect(loops).toContain("{route ? <LoopsRoot key={props.userId ?? 'preview'} route={route} {...props} /> : null}");
  expect(notifications).toContain('hidden={!active}');
  expect(notifications).toContain('{active ? renderPage() : null}');
  expect(plans).toContain('hidden={!active}');
  expect(plans).toContain('{active ? renderPlans() : null}');

  expect(routeRegion).toContain("from './ConsoleRouteContent.js'");
  expect(routeRegion).toContain("from '../../../features/notifications/public.js'");
  expect(routeRegion).toContain("from '../../../features/plans/public.js'");
  expect(routeRegion).not.toContain("from '../../../console/");
  expect(routeRegion).toContain('<ConsoleRouteContent');
  expect(routeRegion).toContain('route: conversation.route,');
  expect(routeRegion).toContain("active: route === 'notifications',");
  expect(routeRegion).toContain('active: routeState.plansRoute !== null,');
  expect(routeRegion).toContain('onOpenChat={(threadId) => shell.navigate(`thread:${threadId}`)}');
});
