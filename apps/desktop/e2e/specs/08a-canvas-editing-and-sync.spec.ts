import { expect, test } from '../fixtures/test.js';
import { openMainWorktree, createCanvas, drawFrame, showLayers } from './studio-helpers.js';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { toasts } from '../fixtures/toasts.js';

test.setTimeout(60_000);

test.describe('Exec Canvas Editing, Real Bundled Studio Host Child Sync, Undo/Redo & Host Recovery', () => {
  test('creates a Canvas tab backed by the real bundled Studio host child, creates a Frame, and syncs undo/redo', async ({
    page,
    tauriHost,
  }) => {
    await openMainWorktree(page);

    await page.getByRole('button', { name: 'New workspace tab' }).first().click();
    await page.getByRole('menuitem', { name: 'New canvas' }).click();

    await expect.poll(() => tauriHost.getInvocations('studio_project_create').length).toBe(1);
    await expect.poll(() => tauriHost.getInvocations('studio_project_open').length).toBe(1);
    await expect(page.getByRole('toolbar', { name: 'Canvas tools' })).toBeVisible();

    await drawFrame(page, tauriHost);

    await expect.poll(() => tauriHost.getInvocations('studio_sync_push').length).toBeGreaterThan(0);
    await expect.poll(() => tauriHost.getInvocations('studio_viewport_report').length).toBeGreaterThan(0);
    await expect.poll(() => tauriHost.getInvocations('studio_selection_report').length).toBeGreaterThan(0);

    await page.getByRole('button', { name: 'Inspector panel' }).click();
    await expect(page.getByText('Export').first()).toBeVisible();

    const openCall = tauriHost.getInvocations('studio_project_open')[0]?.args as {
      client_id: string;
    };
    const pid = [...tauriHost.studio.projectsById.keys()][0]!;
    const undoRes = (await tauriHost.invoke('console', 'studio_undo', {
      project_id: pid,
      client_id: openCall.client_id,
    })) as { history: { canRedo: boolean } };
    expect(undoRes.history.canRedo).toBe(true);
    await expect(page.getByRole('treeitem').filter({ hasText: 'Frame' })).toHaveCount(0);

    const redoRes = (await tauriHost.invoke('console', 'studio_redo', {
      project_id: pid,
      client_id: openCall.client_id,
    })) as { history: { canUndo: boolean } };
    expect(redoRes.history.canUndo).toBe(true);
    await expect(page.getByRole('treeitem').filter({ hasText: 'Frame' })).toHaveCount(1);
  });

  test('renames Canvas, saves draft to saved canvases, and opens saved canvas via CanvasOpenPicker', async ({
    page,
    tauriHost,
  }) => {
    await openMainWorktree(page);

    await createCanvas(page);

    await drawFrame(page, tauriHost);
    await page.getByRole('button', { name: 'Untitled canvas', exact: true }).click();
    const titleInput = page.getByRole('textbox', { name: 'Canvas title' });
    await titleInput.fill('Marketing Landing Page');
    const edit = tauriHost.holdCommand('studio_project_edit');
    const record = [...tauriHost.studio.projectsById.values()][0]!;
    const draftDir = record.projectDir;
    const saveBtn = page.getByRole('button', { name: 'Save canvas' });
    try {
      await saveBtn.click(); // Blur commits the name. Save can race the native title edit.
      await edit.waitForCall;
      await expect(page.getByRole('button', { name: 'Marketing Landing Page', exact: true })).toBeVisible({ timeout: 2_000 });
      await expect(page.getByRole('tab', { name: 'Marketing Landing Page, canvas', exact: true })).toBeVisible({ timeout: 2_000 });
      expect(tauriHost.getInvocations('studio_project_publish_draft')).toHaveLength(0);
    } finally {
      edit.release();
    }

    await expect.poll(() => tauriHost.getInvocations('studio_project_publish_draft').length).toBe(1);
    await expect(page.getByRole('button', { name: 'Canvas saved' })).toBeVisible();
    await expect(stat(draftDir)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(record.projectDir).toContain('/canvases/marketing-landing-page');
    const manifest = JSON.parse(await readFile(join(record.projectDir, 'canvas.json'), 'utf8'));
    expect(manifest).toMatchObject({ id: record.projectId, title: 'Marketing Landing Page' });
    await page.getByRole('button', { name: 'Close Marketing Landing Page', exact: true }).click();
    await createCanvas(page);
    await page.getByRole('button', { name: 'Open Canvas', exact: true }).click();
    const picker = page.getByRole('dialog', { name: 'Open Canvas', exact: true });
    await expect(picker).toBeVisible();
    await picker.getByRole('button', { name: 'Marketing Landing Page' }).click();
    await expect(picker).toBeHidden();
    await expect(page.getByRole('region', { name: 'Marketing Landing Page', exact: true })).toBeVisible();
    await showLayers(page);
    await expect(page.getByRole('treeitem').filter({ hasText: 'Frame' })).toHaveCount(1);
  });

  test('restores the confirmed Canvas tab title when a rename fails', async ({ page, tauriHost }) => {
    await openMainWorktree(page);
    await createCanvas(page);
    await page.getByRole('button', { name: 'Untitled canvas', exact: true }).click();
    const input = page.getByRole('textbox', { name: 'Canvas title' });
    await input.fill('Refused title');
    const edit = tauriHost.holdCommand('studio_project_edit');
    tauriHost.failNext('studio_project_edit', { code: 'studio_unavailable', message: 'Canvas could not be renamed.', retryable: true });
    try {
      await input.press('Enter');
      await edit.waitForCall;
      await expect(page.getByRole('tab', { name: 'Refused title, canvas', exact: true })).toBeVisible();
    } finally {
      edit.release();
    }
    await expect(page.getByRole('tab', { name: 'Untitled canvas, canvas', exact: true })).toBeVisible();
    expect([...tauriHost.studio.projectsById.values()][0]!.title).toBe('Untitled canvas');
  });

  test('updates the Bot Canvas tab while a rename is still pending', async ({ page, tauriHost }) => {
    await page.goto('/console.html');
    await page.getByRole('button', { name: 'New bot', exact: true }).click();
    const setup = page.getByRole('dialog', { name: 'Create bot', exact: true });
    await setup.getByLabel('Name', { exact: true }).fill('Diagram Bot');
    await setup.getByRole('button', { name: 'Create bot', exact: true }).click();
    await expect(setup).toBeHidden();
    const add = page.getByRole('button', { name: 'New resource', exact: true });
    const sidebar = page.getByRole('button', { name: 'Toggle bot sidebar', exact: true });
    await expect(sidebar).toBeVisible();
    if (!await add.isVisible()) await sidebar.click();
    await add.click();
    await page.getByRole('menuitem', { name: 'New canvas', exact: true }).click();
    await page.getByRole('button', { name: 'Untitled canvas', exact: true }).click();
    const input = page.getByRole('textbox', { name: 'Canvas title' });
    await input.fill('Bot diagrams');
    const edit = tauriHost.holdCommand('studio_project_edit');
    try {
      await input.press('Enter');
      await edit.waitForCall;
      await expect(page.getByRole('tab', { name: 'Canvas: Bot diagrams, unsaved changes', exact: true })).toBeVisible();
    } finally {
      edit.release();
    }
    expect(await edit.waitForSettlement).toMatchObject({ ok: true });
    await expect(page.getByRole('region', { name: 'Bot diagrams', exact: true })).toBeVisible();
  });

  test('keeps two live Canvas window faces synchronized with separate client histories', async ({ page, tauriHost }) => {
    await openMainWorktree(page);
    await createCanvas(page);
    const record = [...tauriHost.studio.projectsById.values()][0]!;
    const peer = await page.context().newPage();
    try {
      const payload = { accountKey: tauriHost.state.fapi.userId, tab: { id: 'canvas:sync-peer', kind: 'canvas',
        title: record.title, projectId: record.projectId, slug: record.slug, threadId: record.threadId, pageId: null, draft: record.draft } };
      await peer.goto(`/console.html?standalone_canvas=${encodeURIComponent(JSON.stringify(payload))}`);
      await expect(peer.getByRole('toolbar', { name: 'Canvas tools' })).toBeVisible();
      await expect.poll(() => tauriHost.getInvocations('studio_project_open').length).toBe(2);
      const clients = tauriHost.getInvocations('studio_project_open').map((call) => call.args.client_id);
      expect(new Set(clients).size).toBe(2);
      expect(tauriHost.studio.projectsById.size).toBe(1);
      await drawFrame(page, tauriHost);
      await showLayers(peer);
      await expect(peer.getByRole('treeitem').filter({ hasText: 'Frame' })).toHaveCount(1);
      await drawFrame(peer, tauriHost, 2);
      await expect(page.getByRole('treeitem').filter({ hasText: 'Frame' })).toHaveCount(2);
      await tauriHost.invoke('console', 'studio_undo', { project_id: record.projectId, client_id: clients[0] });
      await expect(page.getByRole('treeitem').filter({ hasText: 'Frame' })).toHaveCount(1);
      await expect(peer.getByRole('treeitem').filter({ hasText: 'Frame' })).toHaveCount(1);
    } finally { await peer.close(); }
  });

  test('refreshes Bot Files and the result card after a closed Canvas title is saved', async ({ page, tauriHost }) => {
    await page.goto('/console.html');
    await page.getByRole('button', { name: 'New bot', exact: true }).click();
    const setup = page.getByRole('dialog', { name: 'Create bot', exact: true });
    await setup.getByLabel('Name', { exact: true }).fill('Launch Bot');
    await setup.getByRole('button', { name: 'Create bot', exact: true }).click();
    await expect(setup).toBeHidden();
    const bot = tauriHost.state.tasks.find((task) => task.title === 'Launch Bot')!;
    const add = page.getByRole('button', { name: 'New resource', exact: true });
    if (!await add.isVisible()) await page.getByRole('button', { name: 'Toggle bot sidebar', exact: true }).click();
    await add.click();
    await page.getByRole('menuitem', { name: 'New canvas', exact: true }).click();
    const rename = async (current: string, next: string) => {
      await page.getByRole('button', { name: current, exact: true }).click();
      const input = page.getByRole('textbox', { name: 'Canvas title' });
      await input.fill(next);
      await input.press('Enter');
      await expect(page.getByRole('region', { name: next, exact: true })).toBeVisible();
    };
    await rename('Untitled canvas', 'Launch poster');
    await page.getByRole('button', { name: 'Save canvas' }).click();
    await expect(page.getByRole('button', { name: 'Canvas saved' })).toBeVisible();

    const record = [...tauriHost.studio.projectsById.values()][0]!;
    let catalogTitle = 'Launch poster';
    const resource = () => ({ resourceId: record.projectId, kind: 'canvas', title: catalogTitle, state: 'saved', version: catalogTitle });
    tauriHost.overrideCommand('personal_resource_list', ({ thread_id }) => ({
      threadId: thread_id, access: 'edit', resources: [{ ...resource(), claim: null }], truncated: false, nextCursor: null,
    }));
    tauriHost.overrideCommand('orchestration_list_active', () => [{ ...tauriHost.state.orchestration.threadRun,
      threadId: record.threadId, parentConversationId: bot.conversationId, receipts: [], personalResources: [resource()],
    }]);
    await tauriHost.emit('exec://orchestration-changed', { threadId: record.threadId });
    const catalog = tauriHost.studio.holdCatalogChange();
    try {
      await rename('Launch poster', 'Updated poster');
      await page.getByRole('button', { name: 'Close Updated poster', exact: true }).click();
      await expect(page.getByRole('button', { name: 'Launch poster', exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Open Launch poster', exact: true })).toBeVisible();
      await expect.poll(async () => JSON.parse(await readFile(join(record.projectDir, 'canvas.json'), 'utf8')).title).toBe('Updated poster');

      catalogTitle = 'Updated poster';
      await tauriHost.emit('studio://catalog-changed', { threadId: 'wt-main' });
      await expect(page.getByRole('button', { name: 'Launch poster', exact: true })).toBeVisible();
    } finally {
      catalog.release();
    }
    await expect(page.getByRole('button', { name: 'Updated poster', exact: true })).toBeVisible({ timeout: 2_000 });
    await catalog.delivered;
    await expect(page.getByRole('button', { name: 'Open Updated poster', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Updated poster', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Updated poster', exact: true })).toBeVisible();
  });

  test('Keep mine and Load from disk choose different real persisted Canvas content', async ({ page, tauriHost }) => {
    await openMainWorktree(page);
    await createCanvas(page);
    await drawFrame(page, tauriHost);
    const record = [...tauriHost.studio.projectsById.values()][0]!;
    const manifest = JSON.parse(await readFile(join(record.projectDir, 'canvas.json'), 'utf8')) as { pages: { file: string }[] };
    const relative = manifest.pages[0]!.file, file = join(record.projectDir, relative);
    await expect.poll(() => readFile(file, 'utf8')).toContain('"name":"Frame 1"');
    const memory = await readFile(file, 'utf8');
    const runId = 'disk-conflict-run';
    await tauriHost.studio.call('run.begin', { projectId: record.projectId, runId, actor: `agent:${runId}` });
    try {
      const disk = memory.replace('"name":"Frame 1"', '"name":"Disk Frame"');
      expect(disk).not.toBe(memory);
      await writeFile(file, disk);
      await tauriHost.studio.call('files.changed', { projectId: record.projectId, paths: [relative] });
      const conflict = toasts(page).getByRole('alert').filter({ hasText: 'changed on disk.' });
      await expect(conflict).toBeVisible();
      await conflict.getByRole('button', { name: 'Keep mine', exact: true }).click();
      await expect(conflict).toHaveCount(0);
      await expect.poll(() => readFile(file, 'utf8')).toBe(memory);
      await expect(page.getByRole('treeitem').filter({ hasText: 'Disk Frame' })).toHaveCount(0);
      await writeFile(file, disk);
      await tauriHost.studio.call('files.changed', { projectId: record.projectId, paths: [relative] });
      await expect(conflict).toBeVisible();
      await conflict.getByRole('button', { name: 'Load from disk', exact: true }).click();
      await expect(conflict).toHaveCount(0);
      await expect(page.getByRole('treeitem').filter({ hasText: 'Disk Frame' })).toHaveCount(1);
      expect(await readFile(file, 'utf8')).toBe(disk);
      expect(tauriHost.getInvocations('studio_project_resolve_conflict').map((call) => call.args.choice)).toEqual(['keep_mine', 'load_disk']);
    } finally { await tauriHost.studio.call('run.end', { projectId: record.projectId, runId, outcome: 'completed' }); }
  });

  test('recovers persisted Canvas content after the bundled Studio child is killed with SIGKILL', async ({
    page,
    tauriHost,
  }) => {
    await openMainWorktree(page);

    await createCanvas(page);

    await drawFrame(page, tauriHost);
    const openCountBefore = tauriHost.getInvocations('studio_project_open').length;
    const record = [...tauriHost.studio.projectsById.values()][0]!;
    const manifest = JSON.parse(await readFile(join(record.projectDir, 'canvas.json'), 'utf8')) as { pages: { file: string }[] };
    await expect.poll(() => readFile(join(record.projectDir, manifest.pages[0]!.file), 'utf8')).toContain('"name":"Frame 1"');
    const original = await tauriHost.studio.ensureChild();
    await tauriHost.studio.restartHost({ forceKill: true });
    expect(original.proc.signalCode).toBe('SIGKILL');
    expect((await tauriHost.studio.ensureChild()).proc.pid).not.toBe(original.proc.pid);

    await expect
      .poll(() => tauriHost.getInvocations('studio_project_open').length)
      .toBeGreaterThan(openCountBefore);
    await expect(page.getByRole('toolbar', { name: 'Canvas tools' })).toBeVisible();
    await showLayers(page);
    await expect(page.getByRole('treeitem').filter({ hasText: 'Frame' })).toHaveCount(1);
  });
});
