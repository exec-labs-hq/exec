import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { ChangeEntry } from '../../../../../entities/workspace/model/files.js';
import type { UnsavedWorkspaceChange } from '../../../../../entities/workspace-tab/model/state.js';
import { groupVisibleWorkspaceChanges, visibleWorkspaceChanges } from '../../model/visible-changes.js';
import { WorkspaceChangesActionBar } from '../WorkspaceChangesActionBar.js';
import { WorkspaceChangesFileList } from '../WorkspaceChangesFileList.js';

let host: HTMLDivElement;
let root: Root;

const unsaved: UnsavedWorkspaceChange[] = [
  {
    path: 'draft.ts', absolutePath: '/repo/draft.ts', title: 'draft.ts', tabId: 'tab-1', additions: 1, deletions: 0,
  },
];
const changes: ChangeEntry[] = [
  { path: 'draft.ts', status: 'M', additions: 1, deletions: 0 },
  { path: 'src/saved.ts', status: 'D', additions: 0, deletions: 1 },
];

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test('preserves unsaved-first file rows, review navigation, and refresh accessibility', async () => {
  const onOpenChange = vi.fn();
  const onOpenReviewPath = vi.fn();
  const onRefresh = vi.fn();
  await act(async () => {
    root.render(
      <WorkspaceChangesFileList
        rootPath="/repo"
        rootLabel="repo"
        groups={groupVisibleWorkspaceChanges(visibleWorkspaceChanges(unsaved, changes))}
        loading={false}
        error={null}
        sectionCollapsed={false}
        reviewCountsByPath={{ 'src/saved.ts': 2 }}
        onToggleSection={vi.fn()}
        onRefresh={onRefresh}
        isFolderCollapsed={() => false}
        onToggleFolder={vi.fn()}
        onOpenChange={onOpenChange}
        onOpenReviewPath={onOpenReviewPath}
        renderFolderIcon={(name) => <span data-folder-icon={name} />}
        renderFileIcon={(name) => <span data-file-icon={name} />}
        visibleStatus={(status) => ({ label: status, className: 'text-success' })}
      />,
    );
  });

  const text = host.textContent ?? '';
  expect(text.indexOf('draft.ts')).toBeLessThan(text.indexOf('saved.ts'));
  expect(host.querySelector('[aria-label="Refresh working tree"]')).not.toBeNull();
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Refresh working tree"]')?.click());
  expect(onRefresh).toHaveBeenCalledOnce();

  const rowButton = [...host.querySelectorAll('button')].find((button) => button.textContent?.includes('draft.ts'));
  await act(async () => rowButton?.click());
  expect(onOpenChange).toHaveBeenCalledWith(expect.objectContaining({ source: 'unsaved', path: 'draft.ts' }));

  const reviewButton = host.querySelector<HTMLButtonElement>('[aria-label="2 AI review comments on src/saved.ts"]');
  await act(async () => reviewButton?.click());
  expect(onOpenReviewPath).toHaveBeenCalledWith('src/saved.ts');
});

test('keeps the fixed review and placeholder pull-request action order', async () => {
  await act(async () => {
    root.render(
      <WorkspaceChangesActionBar
        isReviewAction
        isReviewing={false}
        isPreparing={false}
        hasLatestReview
        reviewPressed
        reviewDisabled={false}
        onReview={vi.fn()}
      />,
    );
  });

  const text = host.textContent ?? '';
  expect(text.indexOf('Review again')).toBeLessThan(text.indexOf('Create a PR'));
  expect(host.querySelector('[aria-pressed="true"]')).not.toBeNull();
});
