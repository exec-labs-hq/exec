import { expect, test } from '../fixtures/test.js';
import { openSeededWorkspace } from './support/open-workspace.js';
import { toasts } from '../fixtures/toasts.js';

const ROOT = '/workspace/.exec-threads/repo-1/wt-main';

test.describe('Library Files reader and workspace integration', () => {
  test('previews native files, opens links in workspace browser, and restores selection and inner scroll after workspace opening', async ({ page, tauriHost }) => {
    const content = '# Library guide\n\n[Documentation](https://docs.exec.test/library)\n\n'
      + Array.from({ length: 90 }, (_, index) => `Paragraph ${index}: Library reader body.

`).join('');
    const path = `${ROOT}/docs/guide.md`;
    tauriHost.state.workspace.files.set(path, {
      name: 'guide.md', path, kind: 'file', content, language: 'markdown', modifiedAt: tauriHost.state.nowMs,
    });
    await page.goto('/console.html');
    await openSeededWorkspace(page, 'Playwright Integration');
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await page.getByRole('tab', { name: /^Files/ }).click();
    await page.getByRole('button', { name: 'Preview file: guide.md', exact: true }).click();
    const reader = page.locator('div[aria-label="Document preview"]');
    await expect(reader.getByRole('heading', { name: 'Library guide' })).toBeVisible();
    await reader.getByRole('link', { name: 'Documentation', exact: true }).click();
    await expect.poll(() => tauriHost.getInvocations('browser_create').length).toBe(1);
    expect(tauriHost.getInvocations('browser_create')[0]!.args).toMatchObject({
      url: 'https://docs.exec.test/library',
    });
    expect(tauriHost.getOpenedExternalUrls()).toHaveLength(0);
    await expect(page.getByRole('textbox', { name: 'Address' })).toHaveValue('https://docs.exec.test/library');
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await reader.evaluate(element => { element.scrollTop = 350; });
    await expect.poll(() => reader.evaluate(element => element.scrollTop)).toBeGreaterThan(250);
    await page.getByRole('button', { name: 'Open file: guide.md', exact: true }).click();
    await expect(page.getByRole('tab', { name: /guide\.md, markdown document/i })).toBeVisible();
    await expect(page.getByRole('tablist', { name: 'Open chats and files' }).first()).toContainText('Playwright Integration');
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await expect(page.getByRole('tab', { name: /^Files/ })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('button', { name: 'Preview file: guide.md', exact: true })).toHaveAttribute('aria-current', 'true');
    await expect.poll(() => reader.evaluate(element => element.scrollTop)).toBeGreaterThan(250);
  });

  test('shows loading and recoverable disk-read errors without opening a workspace', async ({ page, tauriHost }) => {
    const hold = tauriHost.holdCommand('read_file');
    tauriHost.failNext('read_file', { code: 'io_failed', message: 'Cannot read file.' });
    await page.goto('/console.html');
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await page.getByRole('tab', { name: /^Files/ }).click();
    await hold.waitForCall;
    await expect(page.getByRole('status', { name: 'Loading document preview' })).toBeVisible();
    hold.release();
    await expect(toasts(page).getByRole('alert').filter({ hasText: 'This file preview could not be loaded.' })).toBeVisible();
    await toasts(page).getByRole('button', { name: 'Try again', exact: true }).click();
    await expect(page.locator('div[aria-label="Document preview"]').getByRole('heading', { name: 'Exec Monorepo' })).toBeVisible();
    expect(tauriHost.getInvocations('start_create_worktree')).toHaveLength(0);
  });

  test('hydrates the file tree in batches and keeps tree/document scrolling independent across Library tabs', async ({ page, tauriHost }) => {
    for (let index = 0; index < 120; index++) {
      const name = `guide-${String(index).padStart(3, '0')}.md`, path = `${ROOT}/docs/${name}`;
      tauriHost.state.workspace.files.set(path, {
        name, path, kind: 'file', content: `# Guide ${index}

` + 'Reader paragraph.\n\n'.repeat(100),
        language: 'markdown', modifiedAt: tauriHost.state.nowMs - index,
      });
    }
    await page.goto('/console.html');
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await page.getByRole('tab', { name: /^Files/ }).click();
    const tree = page.getByRole('complementary', { name: 'Project files tree' });
    const scroller = tree.locator('div.overflow-y-auto').first();
    await expect(tree.getByRole('button', { name: /^Preview file:/ })).toHaveCount(45);
    await scroller.evaluate(element => { element.scrollTop = element.scrollHeight; });
    await expect.poll(() => tree.getByRole('button', { name: /^Preview file:/ }).count()).toBeGreaterThan(45);
    await page.getByRole('button', { name: 'Preview file: guide-050.md', exact: true }).click();
    const reader = page.locator('div[aria-label="Document preview"]');
    await expect(reader.getByRole('heading', { name: 'Guide 50', exact: true })).toBeVisible();
    await reader.evaluate(element => { element.scrollTop = 300; });
    const treeTop = await scroller.evaluate(element => element.scrollTop);
    await expect.poll(() => reader.evaluate(element => element.scrollTop)).toBeGreaterThan(200);
    expect(await scroller.evaluate(element => element.scrollTop)).toBe(treeTop);
    await page.getByRole('tab', { name: 'Overview', exact: true }).click();
    await page.getByRole('tab', { name: /^Files/ }).click();
    await expect(page.getByRole('button', { name: 'Preview file: guide-050.md', exact: true })).toHaveAttribute('aria-current', 'true');
    await expect.poll(() => reader.evaluate(element => element.scrollTop)).toBeGreaterThan(200);
    await expect.poll(() => scroller.evaluate(element => element.scrollTop)).toBe(treeTop);
  });

  test('retains the page and recovers from catalogue provider failure', async ({ page, tauriHost }) => {
    tauriHost.failNext('library_list_files', { code: 'unavailable', message: 'Folder unavailable.' });
    await page.goto('/console.html');
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Library', exact: true })).toBeVisible();
    await expect(toasts(page).getByRole('alert')).toContainText('Files could not be loaded');
    await toasts(page).getByRole('button', { name: 'Try again', exact: true }).click();
    await page.getByRole('tab', { name: /^Files/ }).click();
    await expect(page.getByRole('button', { name: 'Preview file: README.md', exact: true })).toBeVisible();
    await expect(toasts(page).getByRole('alert')).toHaveCount(0);
  });

  test('refreshes externally edited content and ignores a late read after selection changes', async ({ page, tauriHost }) => {
    const path = `${ROOT}/docs/current.md`;
    tauriHost.state.workspace.files.set(path, {
      name: 'current.md', path, kind: 'file', content: '# Current file', language: 'markdown', modifiedAt: tauriHost.state.nowMs - 1000,
    });
    let releaseOld!: () => void;
    let sawOld!: () => void;
    let finishedOld!: () => void;
    const oldFinished = new Promise<void>(resolve => { finishedOld = resolve; });
    const oldStarted = new Promise<void>(resolve => { sawOld = resolve; });
    const oldRead = new Promise<void>(resolve => { releaseOld = resolve; });
    tauriHost.overrideCommand('read_file', async args => {
      const file = tauriHost.state.workspace.files.get(String(args.path))!;
      if (args.path === `${ROOT}/README.md`) { sawOld(); await oldRead; finishedOld(); }
      return { content: file.content, language: file.language, readOnly: false };
    });
    await page.goto('/console.html');
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await page.getByRole('tab', { name: /^Files/ }).click();
    await oldStarted;
    await page.getByRole('button', { name: 'Preview file: current.md', exact: true }).click();
    const reader = page.locator('div[aria-label="Document preview"]');
    await expect(reader.getByRole('heading', { name: 'Current file', exact: true })).toBeVisible();
    releaseOld();
    await oldFinished;
    await expect(reader.getByRole('heading', { name: 'Current file', exact: true })).toBeVisible();
    await expect(reader.getByRole('heading', { name: 'Exec Monorepo', exact: true })).toHaveCount(0);
    const file = tauriHost.state.workspace.files.get(path)!;
    file.content = '# Updated on disk';
    file.modifiedAt += 1000;
    const before = tauriHost.getInvocations('library_list_files').length;
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect.poll(() => tauriHost.getInvocations('library_list_files').length).toBeGreaterThan(before);
    await expect(reader.getByRole('heading', { name: 'Updated on disk', exact: true })).toBeVisible();
  });

  test('keeps literal Unix backslashes distinct from nested paths in preview and workspace opening', async ({ page, tauriHost }) => {
    for (const [relative, heading] of [['docs\\guide.md', 'Literal filename'], ['docs/guide.md', 'Nested file']]) {
      const path = `${ROOT}/${relative}`;
      tauriHost.state.workspace.files.set(path, {
        name: relative!.split('/').at(-1)!, path, kind: 'file', content: `# ${heading}`,
        language: 'markdown', modifiedAt: tauriHost.state.nowMs,
      });
    }
    await page.goto('/console.html');
    await openSeededWorkspace(page, 'Playwright Integration');
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await page.getByRole('tab', { name: /^Files/ }).click();
    await page.getByRole('button', { name: 'Preview file: docs\\guide.md', exact: true }).click();
    await expect(page.locator('div[aria-label="Document preview"]').getByRole('heading', { name: 'Literal filename' })).toBeVisible();
    await page.getByRole('button', { name: 'Open file: docs\\guide.md', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Right workspace split' }).getByRole('heading', { name: 'Literal filename' })).toBeVisible();
    expect(tauriHost.getInvocations('get_file_metadata').at(-1)?.args.path).toBe(`${ROOT}/docs\\guide.md`);
  });

  test('opens a file and links from another project in its owner worktree workspace and preserves the original workspace chat', async ({ page, tauriHost }) => {
    const workspace = tauriHost.state.workspace;
    workspace.repositories.push({ ...workspace.repositories[0]!, id: 'repo-other', name: 'Other project', path: '/workspace/other' });
    workspace.threads.push({ ...workspace.threads[0]!, id: 'wt-other', repositoryId: 'repo-other', title: 'Other workspace', worktreePath: '/workspace/other/checkout' });
    const path = '/workspace/other/checkout/owner.md';
    workspace.files.set(path, {
      name: 'owner.md', path, kind: 'file', content: '# Other project document\n\n[Other Docs](https://docs.exec.test/other)\n', language: 'markdown', modifiedAt: tauriHost.state.nowMs,
    });
    await page.goto('/console.html');
    await openSeededWorkspace(page, 'Playwright Integration');
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await page.getByRole('tab', { name: /^Files/ }).click();
    await page.getByRole('button', { name: 'Preview file: owner.md', exact: true }).click();
    const reader = page.locator('div[aria-label="Document preview"]');
    await expect(reader.getByRole('heading', { name: 'Other project document' })).toBeVisible();
    await reader.getByRole('link', { name: 'Other Docs', exact: true }).click();
    await expect.poll(() => tauriHost.getInvocations('browser_create').length).toBe(1);
    expect(tauriHost.getInvocations('browser_create')[0]!.args).toMatchObject({
      url: 'https://docs.exec.test/other',
    });
    await expect(page.getByRole('textbox', { name: 'Address' })).toHaveValue('https://docs.exec.test/other');
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await page.getByRole('button', { name: 'Open file: owner.md', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Right workspace split' }).getByRole('heading', { name: 'Other project document' })).toBeVisible();
    expect(tauriHost.getInvocations('get_file_metadata').at(-1)?.args.path).toBe(path);
    await page.getByRole('button', { name: 'Expand sidebar', exact: true }).click();
    await openSeededWorkspace(page, 'Playwright Integration');
    await expect(page.getByRole('tablist', { name: 'Open chats and files' }).first()).toContainText('Playwright Integration');
    await expect(page.getByRole('tab', { name: /owner\.md, markdown document/i })).toHaveCount(0);
    expect(tauriHost.getInvocations('start_create_worktree')).toHaveLength(0);
  });
});
