import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { vi } from 'vitest';
import { newArtifactTab } from '../../../../entities/workspace-tab/model/artifact-tabs.js';
import type { ArtifactOpenSnapshot } from '../../../../platform/tauri/artifacts.js';
import { listeners, mocks, resetPageMocks } from './view-mocks.js';

export const ID = 'art_11111111-2222-3333-4444-555555555555';

const version = (n: number, summary: string) => ({
  id: `v${n}`, number: n, createdAt: '2026-04-19T00:00:00Z', summary: [summary], entry: 'index.html', files: ['index.html'],
});

export function snapshot(overrides: Partial<ArtifactOpenSnapshot> = {}): ArtifactOpenSnapshot {
  return {
    artifactId: ID,
    slug: 'sprint-metrics',
    title: 'Sprint Metrics',
    draft: false,
    folder: 'artifacts/sprint-metrics',
    entry: 'index.html',
    currentVersion: 2,
    activeVersionId: 'v2',
    servedVersionId: null,
    versions: [version(1, 'Initial dashboard'), version(2, 'Added velocity chart')],
    files: ['index.html', 'scripts/charts.js'],
    updatedAt: '2026-04-19T01:00:00Z',
    pageToken: 'tok1',
    ...overrides,
  };
}

export const tab = (overrides: Parameters<typeof newArtifactTab>[0] extends infer T ? Partial<T> : never = {}) =>
  newArtifactTab({ artifactId: ID, slug: 'sprint-metrics', threadId: 'thread-1', title: 'Sprint Metrics', ...overrides });

let host: HTMLDivElement;
let root: Root;

export const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
export const menuItem = (text: string) =>
  [...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((el) => el.textContent?.includes(text))!;
export const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
export const byText = (text: string) => [...host.querySelectorAll('button')].find((el) => el.textContent?.includes(text))!;
export const page = () => host;

export async function mount(element: React.JSX.Element) {
  await act(async () => root.render(element));
  await flush();
}

/** Call from `beforeEach`. */
export function setupView() {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  for (const mock of Object.values(mocks)) mock.mockReset();
  resetPageMocks();
  listeners.clear();
}

/** Call from `afterEach`. */
export async function teardownView() {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
}
