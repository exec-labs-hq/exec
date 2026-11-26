import { expect, test } from '../fixtures/test.js';
import { openMainWorktree } from './studio-helpers.js';

for (const kind of ['editor', 'canvas', 'artifact'] as const) {
  test(`renaming a saved ${kind} updates its expanded folder label without moving its files`, async ({ page, tauriHost }) => {
    const thread = tauriHost.state.workspace.threads.find((item) => item.id === 'wt-main')!;
    const root = thread.worktreePath!;
    const parent = { editor: 'editor', canvas: 'canvases', artifact: 'artifacts' }[kind];
    const sourceName = kind === 'artifact' ? 'artifact.json' : 'canvas.json';
    const threadArgs = { thread_id: thread.id };
    const createEntry = (parent: string, name: string, kind: 'folder' | 'file') =>
      tauriHost.invoke('console', 'create_workspace_entry', { ...threadArgs, parent_path: parent, name, kind });
    await createEntry(root, parent, 'folder');
    await createEntry(`${root}/${parent}`, 'first-cut', 'folder');
    await createEntry(`${root}/${parent}/first-cut`, sourceName, 'file');

    await openMainWorktree(page);
    if (kind === 'artifact') {
      const { artifactId, slug } = await tauriHost.invoke('console', 'artifact_project_create', {
        ...threadArgs, title: 'First cut',
      }) as { artifactId: string; slug: string };
      await tauriHost.emit('artifact://agent-opened', { threadId: thread.id, artifactId, slug, title: 'First cut', draft: false });
    } else {
      const { projectId, slug } = await tauriHost.invoke('console', 'studio_project_create', {
        ...threadArgs, title: 'First cut', ...(kind === 'editor' && { editor: true }),
      }) as { projectId: string; slug: string };
      await tauriHost.emit('studio://agent-opened', { threadId: thread.id, projectId, slug,
        ...(kind === 'editor' && { surface: 'editor' as const }), draft: false });
    }
    const title = page.getByRole('button', { name: 'First cut', exact: true }).and(page.locator('button:not([aria-expanded])'));
    await expect(title).toBeVisible();
    const toggle = page.getByRole('button', { name: 'Toggle files panel' }).first();
    if (await toggle.getAttribute('aria-pressed') !== 'true') await toggle.click();
    const files = page.getByRole('complementary').filter({ has: page.getByRole('separator', { name: 'Resize files panel' }) });
    const group = files.getByRole('button', { name: parent, exact: true });
    await group.click();
    const folder = files.getByRole('button', { name: 'First cut', exact: true });
    await folder.click();
    const source = files.getByRole('button', { name: sourceName, exact: true });
    await expect(source).toBeVisible();

    // Files cannot rename or trash a saved resource folder, and the menu names it by its title.
    await folder.click({ button: 'right' });
    const menu = page.getByRole('menu', { name: 'Actions for First cut', exact: true });
    await expect(menu.getByRole('menuitem', { name: 'Reveal in Finder', exact: true })).toBeVisible();
    await expect(menu.getByRole('menuitem', { name: 'Rename', exact: true })).toHaveCount(0);
    await expect(menu.getByRole('menuitem', { name: 'Delete', exact: true })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);

    if (kind === 'artifact') {
      // The same native rename command is used by a detached window and this tab must follow it.
      await tauriHost.invoke('console', 'artifact_project_rename', { ...threadArgs, slug: 'first-cut', title: 'Final cut' });
    } else {
      await title.click();
      const edit = page.getByRole('textbox', { name: kind === 'editor' ? 'Video title' : 'Canvas title' });
      await edit.fill('Final cut');
      await edit.press('Enter');
    }
    await expect(page.getByRole('tab', { name: /^Final cut(?:,|$)/ })).toBeVisible();
    await expect(files.getByRole('button', { name: 'Final cut', exact: true })).toHaveAttribute('aria-expanded', 'true');
    await expect(source).toBeVisible();
    await expect(folder).toHaveCount(0);
    const saved = await tauriHost.invoke('console', kind === 'artifact' ? 'artifact_project_list' : 'studio_project_list', threadArgs);
    expect(saved).toMatchObject({
      [kind === 'artifact' ? 'artifacts' : 'projects']: expect.arrayContaining([
        expect.objectContaining({ slug: 'first-cut', title: 'Final cut' }),
      ]),
    });
  });
}
