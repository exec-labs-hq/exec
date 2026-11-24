import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { ArtifactListEntry } from '../../../platform/tauri/artifacts.js';
import { useArtifactOpenPicker } from '../runtime/useArtifactOpenPicker.js';

const list = vi.hoisted(() => vi.fn());
vi.mock('../../../platform/tauri/artifacts.js', () => ({
  artifactProjectList: list,
  artifactProjectDiscardDraft: vi.fn(),
}));
let root: Root;
let host: HTMLDivElement;
let picker: ReturnType<typeof useArtifactOpenPicker>;
function Harness() {
  picker = useArtifactOpenPicker({ threadId: 'thread', onSelect: vi.fn(), onDismiss: vi.fn() });
  return null;
}
const row = (slug: string, currentVersion: number, missing = false): ArtifactListEntry => ({
  artifactId: `art_${slug}`, slug, title: slug, currentVersion, missing,
  draft: true, files: [], entry: null, folder: slug, updatedAt: null,
});
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
});
test('the draft picker ignores never-written allocations but preserves content and uncertain drafts', async () => {
  list.mockImplementation(({ draft }: { draft?: boolean }) => Promise.resolve({ artifacts: draft
    ? [row('empty', 0), row('content', 1), row('unreadable', 0, true)]
    : [row('saved', 0)] }));
  await act(async () => root.render(<Harness />));
  expect(picker.savedCount).toBe(1);
  expect(picker.draftsCount).toBe(2);
  await act(async () => picker.chooseScope('drafts'));
  expect(picker.rows.map((item) => item.slug)).toEqual(['content', 'unreadable']);
});

test('draft list failure transitions picker to failed instead of silently showing empty drafts', async () => {
  list.mockImplementation(({ draft }: { draft?: boolean }) =>
    draft ? Promise.reject(new Error('disk unreadable')) : Promise.resolve({ artifacts: [row('saved', 1)] }));
  await act(async () => root.render(<Harness />));
  expect(picker.state).toBe('failed');
});
