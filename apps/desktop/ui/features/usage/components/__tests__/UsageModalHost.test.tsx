import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const read = (path: string): string => readFileSync(resolve(here, path), 'utf8');
const host = read('../UsageModalHost.tsx');
const publicPort = read('../../public.ts');
const overlayRegion = read('../../../../app/console/composition/ConsoleOverlayRegion.tsx');

test('the final host preserves scope-only close and mount behavior', () => {
  expect(host).toContain('if (!scope) return null;');
  expect(host).toContain('<UsageModal');
  expect(host).toContain('open');
  expect(host).toContain('onClose={onCloseScope}');
  expect(host).toContain('scope={scope}');
});

test('the final host preserves period labels, full-usage ordering, and all modal state', () => {
  expect(host).toContain("? { ...overview, updatedLabel: 'Loading local usage…' }");
  expect(host).toContain("? { ...overview, updatedLabel: 'Refreshing local usage…' }");
  expect(host).toContain('loading={awaitingCurrentPeriod || loading}');
  expect(host.indexOf('onCloseScope();')).toBeLessThan(host.indexOf('onNavigateToFullUsage();'));
  expect(host).toContain('onProjectSelect={onProjectSelect}');
  expect(host).toContain('error={error}');
  expect(host).toContain('hasData={hasData}');
  expect(host).toContain('onRetry={onRetry}');
});

test('the Console overlay consumes Usage modal ownership through the feature public port', () => {
  expect(publicPort).toContain("export { UsageModalHost } from './components/UsageModalHost.js';");
  expect(overlayRegion).toContain("from '../../../features/usage/public.js'");
  expect(overlayRegion).toContain('<UsageModalHost');
  expect(overlayRegion).not.toContain("from '../../../console/usage/UsageModal.js'");
});
