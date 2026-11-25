import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { WorkspaceRightPanelChanges } from '../WorkspaceRightPanelChanges.js';
import type { SourceControlPanelProps } from '../../source-control/public.js';

let panel: SourceControlPanelProps;
vi.mock('../../source-control/public.js', () => ({
  SourceControlPanel: (props: SourceControlPanelProps) => {
    panel = props;
    return <div data-testid="source-control">Native source control</div>;
  },
}));
let reviewSectionProps: { onOpenPath?: (relativePath: string) => Promise<boolean> } | undefined;
vi.mock('../../../reviews/public.js', () => ({
  WorkspaceReviewSection: (props: { onOpenPath?: (relativePath: string) => Promise<boolean> }) => {
    reviewSectionProps = props;
    return <div>Existing AI review</div>;
  },
}));
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

test('keeps editor buffers visible and protects their paths while preserving review navigation', async () => {
  const unsaved = { path:'src/draft.ts', absolutePath:'/repo/src/draft.ts', title:'draft.ts', tabId:'editor', additions:2, deletions:0 };
  const openBuffer = vi.fn();
  const onReview = vi.fn();
  const onChanged = vi.fn();
  await act(async () => root.render(<WorkspaceRightPanelChanges rootPath="/repo" repository={null} thread={null} changesVersion={3}
    unsavedChanges={[unsaved]} onOpenChange={vi.fn()} onOpenUnsavedChange={openBuffer}
    onOpenWorkspacePath={async () => true} onRequestReview={onReview} onWorkspaceFilesChanged={onChanged} />));
  expect(panel.unsavedPaths).toEqual(['src/draft.ts']);
  // Editor saves bump this version; the panel must re-read Git when it changes.
  expect(panel.refreshSignal).toBe(3);
  expect(host.textContent).toContain('Save these files before staging');
  expect(host.textContent?.indexOf('src/draft.ts')).toBeLessThan(host.textContent?.indexOf('Native source control') ?? 0);
  await act(async () => host.querySelector<HTMLButtonElement>('[title="src/draft.ts"]')?.click());
  expect(openBuffer).toHaveBeenCalledWith(unsaved);
  panel.onReview(); expect(onReview).toHaveBeenCalledOnce();
  panel.onChanged(); expect(onChanged).toHaveBeenCalledOnce();
  expect(host.textContent).toContain('Existing AI review');
});

test('a missing local PR file has scoped recovery instead of silent failure', async () => {
  await act(async () => root.render(<WorkspaceRightPanelChanges rootPath="/repo" repository={null} thread={null} changesVersion={0}
    unsavedChanges={[]} onOpenChange={vi.fn()} onOpenUnsavedChange={vi.fn()}
    onOpenWorkspacePath={async () => false} onRequestReview={vi.fn()} />));
  await act(async () => panel.onOpenPath?.('remote-only.ts'));
  expect(document.body.textContent).toContain('This file is not available in the current worktree.');
});

test('no active project leaves a useful empty state', async () => {
  await act(async () => root.render(<WorkspaceRightPanelChanges rootPath={null} repository={null} thread={null} changesVersion={0}
    unsavedChanges={[]} onOpenChange={vi.fn()} onOpenUnsavedChange={vi.fn()}
    onOpenWorkspacePath={async () => false} onRequestReview={vi.fn()} />));
  expect(host.querySelector('[data-testid="source-control"]')).toBeNull();
  expect(host.textContent).toContain('Open a project to use source control.');
});

test('review section path navigation routes through openPath recovery handler', async () => {
  await act(async () => root.render(<WorkspaceRightPanelChanges rootPath="/repo" repository={null} thread={null} changesVersion={0}
    unsavedChanges={[]} onOpenChange={vi.fn()} onOpenUnsavedChange={vi.fn()}
    onOpenWorkspacePath={async () => { throw new Error('fs failure'); }} onRequestReview={vi.fn()} />));
  let opened = true;
  await act(async () => {
    opened = await (reviewSectionProps?.onOpenPath?.('src/missing.ts') ?? Promise.resolve(true));
  });
  expect(opened).toBe(false);
  expect(document.body.textContent).toContain("Couldn't open this file. Try opening it from All files.");
});
