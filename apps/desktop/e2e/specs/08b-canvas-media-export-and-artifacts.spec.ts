import { expect, test } from '../fixtures/test.js';
import { openMainWorktree, createCanvas, drawFrame, showLayers } from './studio-helpers.js';
import { stat } from 'node:fs/promises';

test.setTimeout(60_000);

test.describe('Exec Canvas Media Hydration (HTTP 206), Clipboard, Import/Export, Generation Retry & Artifacts', () => {
  test('imports image via studio_media_import, hydrates over exec-studio:// 206 Partial Content, and exports JSX/Tailwind & Figma .fig', async ({
    page,
    tauriHost,
  }) => {
    await openMainWorktree(page);

    await createCanvas(page);

    const mediaResponse = page.waitForResponse((response) => response.url().includes('/__exec_studio_media__/'));
    await page.getByRole('button', { name: 'Import image (I)' }).click();
    await expect.poll(() => tauriHost.getInvocations('studio_media_import').length).toBe(1);
    const response = await mediaResponse;
    expect(response.status()).toBe(206);
    expect(response.headers()['accept-ranges']).toBe('bytes');
    const received = await response.body();
    expect(received.byteLength).toBeGreaterThan(0);
    expect(Number(response.headers()['content-length'])).toBe(received.byteLength);
    expect(response.headers()['content-range']).toMatch(/^bytes 0-\d+\/\d+$/);

    const pid = [...tauriHost.studio.projectsById.keys()][0]!;
    const openCall = tauriHost.getInvocations('studio_project_open')[0]?.args as { client_id: string };

    const importedMedia = (await tauriHost.invoke('console', 'studio_media_import', {
      project_id: pid,
      client_id: openCall.client_id,
      source: 'dialog',
    })) as { result: { nodeIds: string[]; hashes: string[] } };
    const nodeIds = importedMedia.result.nodeIds;
    expect(nodeIds.length).toBeGreaterThan(0);

    const jsxExport = (await tauriHost.invoke('console', 'studio_export_code', {
      project_id: pid,
      node_ids: nodeIds,
      format: 'jsx',
    })) as { code: string };
    expect(jsxExport.code.length).toBeGreaterThan(0);

    const figExport = (await tauriHost.invoke('console', 'studio_export_fig', {
      project_id: pid,
      node_ids: nodeIds,
    })) as { state: string };
    expect(figExport.state).toBe('completed');

    await page.getByRole('button', { name: 'Canvas actions' }).click();
    await page.getByRole('menuitem', { name: 'Import Figma file' }).click();
    await expect.poll(() => tauriHost.getInvocations('studio_import_fig').length).toBe(1);

    await tauriHost.invoke('console', 'studio_clipboard_copy', {
      project_id: pid,
      client_id: openCall.client_id,
      node_ids: nodeIds,
    });
    const pasted = (await tauriHost.invoke('console', 'studio_clipboard_paste', {
      project_id: pid,
      client_id: openCall.client_id,
    })) as { kind: string; nodeIds?: string[] };
    expect(pasted.kind).toBe('scene');
    expect(pasted.nodeIds?.length).toBeGreaterThan(0);
  });

  test('handles image generation failure and explicit retry_of recovery on the real Studio host child', async ({
    page,
    tauriHost,
  }) => {
    await openMainWorktree(page);

    await createCanvas(page);

    const pid = [...tauriHost.studio.projectsById.keys()][0]!;
    const openCall = tauriHost.getInvocations('studio_project_open')[0]?.args as { client_id: string };

    (tauriHost as any).setFailNextStudioGeneration(true);
    const firstGen = (await tauriHost.invoke('console', 'studio_generate_image', {
      project_id: pid,
      client_id: openCall.client_id,
      request: { prompt: 'Minimalist audio waveform card', count: 1 },
    })) as { generationId: string; placeholders: string[] };
    expect(firstGen.generationId).toBeTruthy();
    expect(firstGen.placeholders).toHaveLength(1);

    await expect
      .poll(async () => {
        const st = await tauriHost.studio.call('generation.status', {
          projectId: pid,
          generationId: firstGen.generationId,
        });
        return st.state;
      })
      .toBe('failed');

    const retriedGen = (await tauriHost.invoke('console', 'studio_generate_image', {
      project_id: pid,
      client_id: openCall.client_id,
      retry_of: firstGen.generationId,
    })) as { generationId: string; placeholders: string[] };

    await expect
      .poll(async () => {
        const st = await tauriHost.studio.call('generation.status', {
          projectId: pid,
          generationId: retriedGen.generationId,
        });
        return st.state;
      })
      .toBe('done');
  });

  test('copies JSX and Tailwind through Inspector controls into the real browser clipboard', async ({ page, tauriHost, browserName }) => {
    await page.context().grantPermissions(browserName === 'chromium' ? ['clipboard-read', 'clipboard-write'] : ['clipboard-read']);
    await openMainWorktree(page);
    await createCanvas(page);
    await drawFrame(page, tauriHost);
    await page.getByRole('button', { name: 'Inspector panel' }).click();
    for (const format of ['JSX', 'Tailwind']) {
      await page.evaluate(() => navigator.clipboard.writeText('before-export'));
      await page.getByRole('radiogroup', { name: 'Export format' }).getByRole('radio', { name: format, exact: true }).click();
      await page.getByRole('button', { name: `Copy ${format}`, exact: true }).click();
      await expect(page.getByRole('status').filter({ hasText: 'Copied.' })).toBeVisible();
      const code = await page.evaluate(() => navigator.clipboard.readText());
      expect(code).not.toBe('before-export');
      expect(code).toContain(format === 'Tailwind' ? 'className=' : '<');
      expect(tauriHost.getInvocations('studio_export_code').at(-1)?.args.format).toBe(format.toLowerCase());
    }
    await page.getByLabel('Canvas drawing surface', { exact: true }).focus();
    await page.keyboard.press('ControlOrMeta+c');
    await expect.poll(() => tauriHost.getInvocations('studio_clipboard_copy').length).toBe(1);
    await expect.poll(() => tauriHost.studio.clipboardHtml).toBeTruthy();
    await page.keyboard.press('ControlOrMeta+v');
    await expect.poll(() => tauriHost.getInvocations('studio_clipboard_paste').length).toBe(1);
    await showLayers(page);
    await expect(page.getByRole('treeitem').filter({ hasText: 'Frame' })).toHaveCount(2);
  });

  test('undoes a completed Canvas agent run while preserving person edits', async ({ page, tauriHost }) => {
    await openMainWorktree(page);
    await createCanvas(page);
    await drawFrame(page, tauriHost);
    const projectId = [...tauriHost.studio.projectsById.keys()][0]!;
    // The dock sends ordinary chat with Canvas context; scoped runs have a native command entry point.
    const identity = { thread_id: 'wt-main', project_id: projectId, harness_id: 'codex' };
    const started = await tauriHost.invoke('console', 'canvas_harness_session_create', identity) as { runId: string; ready: { binding: { sessionId: string } } };
    const session = { ...identity, session_id: started.ready.binding.sessionId };
    await tauriHost.invoke('console', 'canvas_harness_session_send', { ...session, text: 'Create a hero frame.' });
    await expect(page.getByRole('treeitem').filter({ hasText: 'Agent Hero Section' })).toHaveCount(1);
    await tauriHost.invoke('console', 'canvas_harness_session_close', session);
    const ended = await tauriHost.invoke('console', 'studio_run_end', { project_id: projectId, run_id: started.runId, outcome: 'completed' }) as { summary: { created: number } };
    expect(ended.summary.created).toBeGreaterThan(0);
    const undone = await tauriHost.invoke('console', 'studio_run_undo', { project_id: projectId, run_id: started.runId }) as { undone: number };
    expect(undone.undone).toBeGreaterThan(0);
    await showLayers(page);
    await expect(page.getByRole('treeitem').filter({ hasText: 'Agent Hero Section' })).toHaveCount(0);
    await expect(page.getByRole('treeitem').filter({ hasText: 'Frame 1' })).toHaveCount(1);
  });

  test('restores the selected historical Artifact bytes as a new latest version through the UI', async ({ page }) => {
    await openMainWorktree(page);
    await page.getByRole('button', { name: 'New workspace tab' }).first().click();
    await page.getByRole('menuitem', { name: 'New artifact', exact: true }).click();
    await page.getByRole('button', { name: 'Artifact actions', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Open artifact', exact: true }).click();
    await page.getByRole('dialog', { name: 'Open Artifact' }).getByRole('button', { name: /^Architecture Overview Version/ }).click();
    await page.getByRole('button', { name: 'Source files', exact: true }).click();
    await page.getByRole('menuitem', { name: 'index.html', exact: true }).click();
    const source = page.getByLabel('Source of index.html');
    await expect(source).toContainText('Architecture Overview v2');
    await expect(source).toContainText('Interactive metric chart');
    await page.getByRole('button', { name: 'Version history', exact: true }).click();
    await page.getByRole('menuitem', { name: /Initial layout/ }).click();
    await expect(source).toContainText('Architecture Overview v1');
    await expect(source).not.toContainText('Interactive metric chart');
    await page.getByRole('button', { name: 'Restore this version', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Version history', exact: true })).toContainText('v3');
    await expect(source).toContainText('Architecture Overview v1');
    await expect(source).not.toContainText('Interactive metric chart');
    await page.getByRole('button', { name: 'Source files', exact: true }).click();
    await expect(page.getByRole('menuitem', { name: 'styles.css', exact: true })).toHaveCount(0);
    await page.keyboard.press('Escape');
  });

  test('closing an empty draft unloads the real host and removes its owned directory', async ({ page, tauriHost }) => {
    await openMainWorktree(page);
    await createCanvas(page);
    const record = [...tauriHost.studio.projectsById.values()][0]!;
    const draftDir = record.projectDir;
    await page.getByRole('button', { name: 'Close Untitled canvas', exact: true }).click();
    const dialog = page.getByRole('alertdialog', { name: 'Close this canvas?' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await expect.poll(() => tauriHost.getInvocations('studio_project_discard_draft').length).toBe(1);
    await expect.poll(() => tauriHost.studio.projectsById.has(record.projectId)).toBe(false);
    await expect(stat(draftDir)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  test('Save in the artifact close dialog publishes the named draft', async ({ page, tauriHost }) => {
    await openMainWorktree(page);
    await page.getByRole('button', { name: 'New workspace tab' }).first().click();
    await page.getByRole('menuitem', { name: 'New artifact', exact: true }).click();
    await page.getByRole('button', { name: 'Artifact actions', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Rename', exact: true }).click();
    const title = page.getByRole('textbox', { name: 'Artifact title' });
    await title.fill('Published artifact');
    await title.press('Enter');
    await expect(page.getByRole('button', { name: 'Close Published artifact', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Close Published artifact', exact: true }).click();
    const dialog = page.getByRole('alertdialog', { name: 'Save this artifact?' });
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect.poll(() => tauriHost.getInvocations('artifact_project_publish_draft').length).toBe(1);
    expect(tauriHost.getInvocations('artifact_project_publish_draft')[0]!.args.title).toBe('Published artifact');
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('button', { name: 'Close Published artifact', exact: true })).toHaveCount(0);
    const saved = await tauriHost.invoke('console', 'artifact_project_list', { thread_id: 'wt-main', draft: false }) as { artifacts: { title: string }[] };
    expect(saved.artifacts.some((artifact) => artifact.title === 'Published artifact')).toBe(true);
  });

  test('deletes an artifact draft from the picker and removes its list entry', async ({ page, tauriHost }) => {
    await openMainWorktree(page);
    await page.getByRole('button', { name: 'New workspace tab' }).first().click();
    await page.getByRole('menuitem', { name: 'New artifact', exact: true }).click();
    await page.getByRole('button', { name: 'Artifact actions', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Open artifact', exact: true }).click();
    const picker = page.getByRole('dialog', { name: 'Open Artifact', exact: true });
    await expect(picker).toBeVisible();
    await picker.getByRole('radio', { name: /Drafts/ }).click();
    const remove = picker.getByRole('button', { name: 'Delete draft Untitled artifact', exact: true });
    await expect(remove).toBeVisible();
    await remove.click();
    await expect.poll(() => tauriHost.getInvocations('artifact_project_discard_draft').length).toBe(1);
    await expect(remove).toHaveCount(0);
    const drafts = await tauriHost.invoke('console', 'artifact_project_list', { thread_id: 'wt-main', draft: true }) as { artifacts: unknown[] };
    expect(drafts.artifacts).toHaveLength(0);
  });

  test('opens Artifact tab, loads native page bounds, inspects source files, and prompts ArtifactDraftCloseDialog on draft close', async ({
    page,
    tauriHost,
  }) => {
    await openMainWorktree(page);

    await page.getByRole('button', { name: 'New workspace tab' }).first().click();
    await page.getByRole('menuitem', { name: 'New artifact' }).click();

    await expect.poll(() => tauriHost.getInvocations('artifact_project_create').length).toBe(1);
    await expect.poll(() => tauriHost.getInvocations('artifact_project_open').length).toBeGreaterThan(0);
    await expect.poll(() => tauriHost.getInvocations('artifact_page_open').length).toBeGreaterThan(0);

    const sourceFilesBtn = page.getByRole('button', { name: 'Source files' });
    await expect(sourceFilesBtn).toBeVisible();
    await sourceFilesBtn.click();

    await page.getByRole('menuitem', { name: 'index.html' }).click();
    await expect.poll(() => tauriHost.getInvocations('artifact_project_read_file').length).toBeGreaterThan(0);

    await page.getByRole('button', { name: 'Close Untitled artifact' }).click();
    const closeDialog = page.getByRole('alertdialog');
    await expect(closeDialog).toBeVisible();
    await closeDialog.getByRole('button', { name: 'Keep as draft' }).click();
    await expect(closeDialog).toBeHidden();
  });
});
