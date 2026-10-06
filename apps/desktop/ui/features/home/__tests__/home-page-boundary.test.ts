import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const directory = dirname(fileURLToPath(import.meta.url));
const screenSource = readFileSync(resolve(directory, '../screens/HomePage.tsx'), 'utf8');
const composerSource = readFileSync(resolve(directory, '../components/HomeComposer.tsx'), 'utf8');
const entryFlowSource = readFileSync(resolve(directory, '../hooks/useHomeEntryFlow.ts'), 'utf8');
const publicPortSource = readFileSync(resolve(directory, '../public.ts'), 'utf8');
const brandHeaderSource = readFileSync(resolve(directory, '../components/ExecBrandHeader.tsx'), 'utf8');
const homeRegionSource = readFileSync(resolve(directory, '../../../app/console/composition/ConsoleHomeRegion.tsx'), 'utf8');

test('Home feature owns the rendered screen', () => {
  expect(publicPortSource).toContain("from './screens/HomePage.js'");
  expect(publicPortSource).toContain("from './components/HomeComposer.js'");
  expect(homeRegionSource).toContain("from '../../../features/home/public.js'");
  expect(homeRegionSource).toContain('<HomePage');
  expect(homeRegionSource).toContain('<HomeComposer');
  expect(screenSource).toContain('composer: ReactNode');
  expect(screenSource).toContain('notifications: ReactNode');
  expect(screenSource).toContain('{composer}');
  expect(screenSource).toContain('{notifications}');
  expect(screenSource).not.toContain('console/');
  expect(brandHeaderSource).not.toContain('console/');
  for (const action of ['onStartFromScratch', 'onOpenGitHub', 'onOpenRepository', 'onOpenProfile']) {
    expect(screenSource).toContain(action);
  }
  expect(composerSource).toContain('useHomeEntryFlow');
  expect(composerSource).toContain('<TaskComposer');
  expect(entryFlowSource).not.toContain('console/');
  const terminal = entryFlowSource.indexOf('if (homeTerminalAgent)');
  const loop = entryFlowSource.indexOf("if (workMode === 'loop')");
  const plan = entryFlowSource.indexOf("if (workMode === 'plan')");
  const free = entryFlowSource.indexOf('void onStartFreeFlow(');
  expect(terminal).toBeGreaterThan(-1);
  expect(terminal).toBeLessThan(loop);
  expect(loop).toBeLessThan(plan);
  expect(plan).toBeLessThan(free);
  expect(entryFlowSource).toContain('composeRequestText(text, pastedText)');
});

test('HomePage action cards order Clone from GitHub last and apply signature hover effect', () => {
  const scratchIndex = screenSource.indexOf("'Start from scratch'");
  const openProjectIndex = screenSource.indexOf("'Open Project'");
  const cloneGitHubIndex = screenSource.indexOf("'Clone from GitHub'");
  expect(scratchIndex).toBeGreaterThan(-1);
  expect(openProjectIndex).toBeGreaterThan(scratchIndex);
  expect(cloneGitHubIndex).toBeGreaterThan(openProjectIndex);
  expect(screenSource).toContain('hover:border-primary/40');
  expect(screenSource).toContain('group-hover:text-primary');
  expect(screenSource).toContain('group-hover:bg-primary/15');
});
