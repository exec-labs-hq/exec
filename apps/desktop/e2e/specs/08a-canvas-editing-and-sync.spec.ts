import { expect, test } from '../fixtures/test.js';
import { openMainWorktree, createCanvas, drawFrame, showLayers } from './studio-helpers.js';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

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

    await page.getByRole('button', { name: 'Canvas actions' }).click();
    await page.getByRole('menuitem', { name: 'Rename' }).click();

    const titleInput = page.getByRole('textbox', { name: 'Canvas title' });
    await expect(titleInput).toBeVisible();
    await titleInput.fill('Marketing Landing Page');
    await titleInput.press('Enter');

    await expect.poll(() => tauriHost.getInvocations('studio_project_edit').length).toBe(1);

    await drawFrame(page, tauriHost);
    const record = [...tauriHost.studio.projectsById.values()][0]!;
    const draftDir = record.projectDir;
    const saveBtn = page.getByRole('button', { name: 'Save canvas' });
    await expect(saveBtn).toBeVisible();
    await saveBtn.click();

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
      const conflict = page.getByRole('alert').filter({ hasText: 'changed on disk.' });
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
