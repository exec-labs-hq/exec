import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { ArtifactListEntry } from '../../../platform/tauri/artifacts.js';
import { ArtifactOpenPicker } from '../components/ArtifactOpenPicker.js';

const list = vi.hoisted(() => vi.fn());
vi.mock('../../../platform/tauri/artifacts.js', () => ({
  artifactProjectList: list,
  artifactProjectDiscardDraft: vi.fn(),
}));
let root: Root;
let host: HTMLDivElement;
const onSelect = vi.fn();
const item = (draft: boolean): ArtifactListEntry => ({
  artifactId: draft ? 'art_draft' : 'art_saved',
  slug: 'release-report',
  title: 'Release report',
  draft,
  currentVersion: 3,
  entry: 'index.html',
  files: ['index.html'],
  folder: 'artifacts/release-report',
  updatedAt: '2026-10-15T10:00:00Z',
  missing: false,
});
const button = (text: string) => [...document.body.querySelectorAll('button')]
  .find(element => element.textContent?.includes(text))!;
async function mount() {
  await act(async () => root.render(
    <ArtifactOpenPicker threadId="thread" onSelect={onSelect} onDismiss={vi.fn()} />,
  ));
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  list.mockImplementation(({ draft = false }: { draft?: boolean }) =>
    Promise.resolve({ artifacts: [item(draft)] }));
  onSelect.mockResolvedValue('tab');
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
});

test.each(['saved', 'drafts'])('the %s description uses sentence-case typography', async scope => {
  await mount();
  if (scope === 'drafts') await act(async () => button('Drafts (1)').click());
  const copy = scope === 'saved' ? 'Saved in this repository' : 'Drafts stay local until you save them';
  const description = [...document.body.querySelectorAll('p')].find(element => element.textContent === copy);
  expect(description).toBeDefined();
  expect(description!.classList.contains('type-hint')).toBe(false);
});

test('scope switching keeps the selector and opens the selected draft', async () => {
  await mount();
  expect(document.body.querySelector('input[aria-label="Search artifacts"]')).not.toBeNull();
  await act(async () => button('Drafts (1)').click());
  expect(document.body.querySelector('[role="radio"][aria-checked="true"]')?.textContent).toBe('Drafts (1)');
  await act(async () => button('Release report').click());
  expect(onSelect).toHaveBeenCalledWith('release-report', 'art_draft', true);
});
