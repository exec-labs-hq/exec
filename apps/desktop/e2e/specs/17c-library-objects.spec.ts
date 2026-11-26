import { expect, test } from '../fixtures/test.js';
import { openMainWorktree } from './studio-helpers.js';
import { openSeededWorkspace } from './support/open-workspace.js';
import { toasts } from '../fixtures/toasts.js';

test.setTimeout(60_000);

test.describe('Library artifacts and canvases use workspace viewers', () => {
  test('filters saved and draft artifacts and opens their native source in the existing workspace', async ({ page, tauriHost }) => {
    await tauriHost.invoke('console', 'artifact_project_create', {
      thread_id: 'wt-main', title: 'Library draft artifact', draft: true,
    });
    await openMainWorktree(page);
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await page.getByRole('tab', { name: /^Artifacts/ }).click();
    const filters = page.getByRole('radiogroup', { name: 'Filter by state' });
    const saved = page.getByRole('button', { name: 'Open artifact: Architecture Overview, saved', exact: true });
    const draft = page.getByRole('button', { name: 'Open artifact: Library draft artifact, draft', exact: true });
    await filters.getByRole('radio', { name: /^Saved/ }).click();
    await expect(saved).toBeVisible();
    await expect(draft).toHaveCount(0);
    await saved.click();
    await expect(page.getByRole('button', { name: 'Artifact actions', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Source files', exact: true }).click();
    await page.getByRole('menuitem', { name: 'index.html', exact: true }).click();
    await expect(page.getByLabel('Source of index.html')).toContainText('Architecture Overview v2');
    await expect(page.getByRole('tablist', { name: 'Open chats and files' }).first()).toContainText('Playwright Integration');
    await expect.poll(() => tauriHost.getInvocations('artifact_page_open').length).toBeGreaterThan(0);

    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await expect(filters.getByRole('radio', { name: /^Saved/ })).toHaveAttribute('aria-checked', 'true');
    await filters.getByRole('radio', { name: /^Drafts/ }).click();
    await expect(saved).toHaveCount(0);
    await draft.click();
    await page.getByRole('button', { name: 'Source files', exact: true }).click();
    await page.getByRole('menuitem', { name: 'index.html', exact: true }).click();
    await expect(page.getByLabel('Source of index.html')).toContainText('Library draft artifact v2');
    expect(tauriHost.getInvocations('artifact_project_open').at(-1)?.args).toMatchObject({
      thread_id: 'wt-main', slug: 'library-draft-artifact', draft: true,
    });
    expect(tauriHost.getInvocations('start_create_worktree')).toHaveLength(0);
  });

  test('filters saved and draft canvases and opens each real Studio document in the right split', async ({ page, tauriHost }) => {
    const records: { title: string; draft: boolean; projectId: string; slug: string }[] = [];
    for (const draft of [false, true]) {
      const title = draft ? 'Library draft canvas' : 'Library saved canvas';
      const created = await tauriHost.invoke('console', 'studio_project_create', {
        thread_id: 'wt-main', title, draft,
      }) as { projectId: string; slug: string };
      records.push({ ...created, title, draft });
    }
    await openMainWorktree(page);
    for (const record of records) {
      await page.getByRole('button', { name: 'Library', exact: true }).click();
      await page.getByRole('tab', { name: /^Canvases/ }).click();
      const filters = page.getByRole('radiogroup', { name: 'Filter by state' });
      await filters.getByRole('radio', { name: record.draft ? /^Drafts/ : /^Saved/ }).click();
      const state = record.draft ? 'draft' : 'saved';
      const other = records.find(value => value.draft !== record.draft)!;
      await expect(page.getByRole('button', {
        name: `Open canvas: ${other.title}, ${other.draft ? 'draft' : 'saved'}`, exact: true,
      })).toHaveCount(0);
      await page.getByRole('button', { name: `Open canvas: ${record.title}, ${state}`, exact: true }).click();
      await expect(page.getByRole('region', { name: record.title, exact: true })).toBeVisible();
      await expect(page.getByRole('toolbar', { name: 'Canvas tools' })).toBeVisible();
      await expect(page.getByLabel('Canvas drawing surface', { exact: true })).toBeVisible();
      await expect(page.getByRole('tablist', { name: 'Open chats and files' }).first()).toContainText('Playwright Integration');
      await expect.poll(() => tauriHost.getInvocations('studio_project_open').some(call =>
        call.args.slug === record.slug && Boolean(call.args.draft) === record.draft && call.args.thread_id === 'wt-main',
      )).toBe(true);
      expect(tauriHost.studio.projectsById.has(record.projectId)).toBe(true);
    }
    expect(tauriHost.getInvocations('studio_project_create')).toHaveLength(2);
    expect(tauriHost.getInvocations('start_create_worktree')).toHaveLength(0);
  });

  test('contains an artifact source read failure and lets the person return to the preview and read again', async ({ page, tauriHost }) => {
    await openMainWorktree(page);
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await page.getByRole('tab', { name: /^Artifacts/ }).click();
    await page.getByRole('button', { name: 'Open artifact: Architecture Overview, saved', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Source files', exact: true })).toBeVisible();
    tauriHost.failNext('artifact_project_read_file', { code: 'io_failed', message: 'Cannot read artifact source.' });
    await page.getByRole('button', { name: 'Source files', exact: true }).click();
    await page.getByRole('menuitem', { name: 'index.html', exact: true }).click();
    await expect(toasts(page).getByRole('alert').filter({ hasText: 'This file could not be read.' })).toBeVisible();
    await expect(page.getByLabel('Source of index.html')).toHaveCount(0);
    // The top-end toast covers the header controls until it is dismissed.
    await toasts(page).getByRole('button', { name: /Dismiss/ }).click();
    await page.getByRole('button', { name: 'Back to preview', exact: true }).click();
    await page.getByRole('button', { name: 'Source files', exact: true }).click();
    await page.getByRole('menuitem', { name: 'index.html', exact: true }).click();
    await expect(page.getByLabel('Source of index.html')).toContainText('Architecture Overview v2');
    await expect(page.getByRole('alert').filter({ hasText: 'This file could not be read.' })).toHaveCount(0);
  });

  test('refreshes the Project Library when Studio saves a Canvas title', async ({ page, tauriHost }) => {
    const client = 'catalogue-check';
    const created = await tauriHost.invoke('console', 'studio_project_create', {
      thread_id: 'wt-main', title: 'Original canvas', draft: false,
    }) as { projectId: string; slug: string };
    await tauriHost.invoke('console', 'studio_project_open', { thread_id: 'wt-main', slug: created.slug, client_id: client });
    await openMainWorktree(page);
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await page.getByRole('tab', { name: /^Canvases/ }).click();
    const original = page.getByRole('button', { name: 'Open canvas: Original canvas, saved', exact: true });
    await expect(original).toBeVisible();
    await tauriHost.invoke('console', 'studio_project_edit', {
      project_id: created.projectId, client_id: client, edit: { kind: 'title', title: 'Renamed project canvas' },
    });
    await expect(page.getByRole('button', { name: 'Open canvas: Renamed project canvas, saved', exact: true })).toBeVisible();
    await expect(original).toHaveCount(0);
  });

  test('a draft removed after catalogue loading leaves Library and the existing chat intact', async ({ page, tauriHost }) => {
    const artifact = await tauriHost.invoke('console', 'artifact_project_create', {
      thread_id: 'wt-main', title: 'Vanishing artifact', draft: true,
    }) as { slug: string };
    await openMainWorktree(page);
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await page.getByRole('tab', { name: /^Artifacts/ }).click();
    await page.getByRole('radiogroup', { name: 'Filter by state' }).getByRole('radio', { name: /^Drafts/ }).click();
    const row = page.getByRole('button', { name: 'Open artifact: Vanishing artifact, draft', exact: true });
    await expect(row).toBeVisible();
    await tauriHost.invoke('console', 'artifact_project_discard_draft', {
      thread_id: 'wt-main', slug: artifact.slug,
    });
    await row.click();
    await expect(toasts(page).getByRole('alert').filter({ hasText: 'This item could not be opened.' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Library', exact: true })).toBeVisible();
    expect(tauriHost.getInvocations('artifact_project_open')).toHaveLength(0);
    expect(tauriHost.getInvocations('start_create_worktree')).toHaveLength(0);
    await page.getByText('Playwright Integration', { exact: true }).first().click();
    await expect(page.getByRole('tablist', { name: 'Open chats and files' }).first()).toContainText('Playwright Integration');
    await expect(page.getByRole('button', { name: 'Artifact actions', exact: true })).toHaveCount(0);
  });

  test('opens a canvas from another project without placing it in the previous workspace', async ({ page, tauriHost }) => {
    const workspace = tauriHost.state.workspace;
    workspace.repositories.push({ ...workspace.repositories[0]!, id: 'canvas-repo', name: 'Canvas project', path: '/workspace/canvas-project' });
    workspace.threads.push({ ...workspace.threads[0]!, id: 'canvas-thread', repositoryId: 'canvas-repo', title: 'Canvas workspace', worktreePath: '/workspace/canvas-project/checkout' });
    const created = await tauriHost.invoke('console', 'studio_project_create', {
      thread_id: 'canvas-thread', title: 'Other project canvas', draft: false,
    }) as { projectId: string; slug: string };
    tauriHost.overrideCommand('studio_project_list', args => ({ projects: args.thread_id === 'canvas-thread' && !args.draft ? [{
      projectId: created.projectId, slug: created.slug, title: 'Other project canvas',
      pages: [{ id: '0:1', name: 'Page 1', file: 'pages/page-1.pen' }],
      updatedAt: '2026-10-16T12:00:00Z', missing: false,
    }] : [] }));
    await openMainWorktree(page);
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await page.getByRole('tab', { name: /^Canvases/ }).click();
    await page.getByRole('button', { name: 'Open canvas: Other project canvas, saved', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Other project canvas', exact: true })).toBeVisible();
    await expect.poll(() => tauriHost.getInvocations('studio_project_open').some(call =>
      call.args.thread_id === 'canvas-thread' && call.args.slug === created.slug,
    )).toBe(true);
    await page.getByRole('button', { name: 'Expand sidebar', exact: true }).click();
    await openSeededWorkspace(page, 'Playwright Integration');
    await expect(page.getByRole('tablist', { name: 'Open chats and files' }).first()).toContainText('Playwright Integration');
    await expect(page.getByRole('tab', { name: 'Other project canvas, canvas', exact: true })).toHaveCount(0);
  });

  test('opening rows from Overview, Artifacts, and Canvases activates the clicked markdown, artifact, or canvas in the split screen instead of sticking on the first split tab', async ({ page, tauriHost }) => {
    const guidePath = '/workspace/.exec-threads/repo-1/wt-main/docs/guide.md';
    tauriHost.state.workspace.files.set(guidePath, {
      name: 'guide.md',
      path: guidePath,
      kind: 'file',
      content: '# Split Screen Markdown Guide',
      language: 'markdown',
      modifiedAt: tauriHost.state.nowMs + 1000,
    });
    for (const title of ['First split canvas', 'Second split canvas']) {
      await tauriHost.invoke('console', 'studio_project_create', {
        thread_id: 'wt-main',
        title,
        draft: false,
      });
    }

    await openMainWorktree(page);
    const rightSplit = page.getByRole('region', { name: 'Right workspace split' });

    // 1. Open a Markdown row from Overview first
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await page.getByRole('tab', { name: 'Overview', exact: true }).click();
    await page.getByRole('button', { name: 'Open file: guide.md, saved', exact: true }).click();
    await expect(rightSplit.getByRole('heading', { name: 'Split Screen Markdown Guide', exact: true })).toBeVisible();

    // 2. Open First split canvas from Canvases tab and interact with it
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await page.getByRole('tab', { name: /^Canvases/ }).click();
    await page.getByRole('button', { name: 'Open canvas: First split canvas, saved', exact: true }).click();
    await expect(rightSplit.getByRole('region', { name: 'First split canvas', exact: true })).toBeVisible();
    await rightSplit.getByRole('region', { name: 'Empty canvas', exact: true }).click();

    // 3. Open an Artifact row from Artifacts tab while First split canvas is in the split screen
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await page.getByRole('tab', { name: /^Artifacts/ }).click();
    await page.getByRole('button', { name: 'Open artifact: Architecture Overview, saved', exact: true }).click();
    await expect(rightSplit.getByRole('button', { name: 'Artifact actions', exact: true })).toBeVisible();

    // 4. Open Second split canvas from Canvases tab
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await page.getByRole('tab', { name: /^Canvases/ }).click();
    await page.getByRole('button', { name: 'Open canvas: Second split canvas, saved', exact: true }).click();
    await expect(rightSplit.getByRole('region', { name: 'Second split canvas', exact: true })).toBeVisible();

    // 5. Re-open already-open Markdown, Artifact, and Canvas rows from Overview
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await page.getByRole('tab', { name: 'Overview', exact: true }).click();
    await page.getByRole('button', { name: 'Open file: guide.md, saved', exact: true }).click();
    await expect(rightSplit.getByRole('heading', { name: 'Split Screen Markdown Guide', exact: true })).toBeVisible();

    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await page.getByRole('button', { name: 'Open artifact: Architecture Overview, saved', exact: true }).click();
    await expect(rightSplit.getByRole('button', { name: 'Artifact actions', exact: true })).toBeVisible();

    // 6. Reload (restoring persisted split tabs from localStorage) and open Second split canvas from Overview
    await page.reload();
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await page.getByRole('button', { name: 'Open canvas: Second split canvas, saved', exact: true }).click();
    await expect(rightSplit.getByRole('region', { name: 'Second split canvas', exact: true })).toBeVisible();
  });
});
