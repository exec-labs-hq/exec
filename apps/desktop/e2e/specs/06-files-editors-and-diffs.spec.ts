import { expect, test } from '../fixtures/test.js';
import { appendInMonaco, expandTreeFolder, openFilesPanel, pressSave, openTreeFile, WORKTREE } from './helpers/workspace-files.js';
import { emitHarnessEvent } from './helpers/workspace-harness-events.js';
import { fileAction, installPdfDocument, nameEntry } from './support/file-acceptance.js';
import { toasts } from '../fixtures/toasts.js';

const INDEX = `${WORKTREE}/src/index.ts`;
const INDEX_SOURCE = "export const APP_NAME = 'Exec Console';\nexport function greet(): string {\n  return APP_NAME;\n}\n";

test.describe('Right Panel Files Tree, Monaco Code Editor, Diffs, Markdown Document & Large File Views', () => {
  test('edits index.ts in Monaco and saves the exact content through write_file', async ({ page, tauriHost }) => {
    await openFilesPanel(page);
    await expandTreeFolder(page, 'src');
    await openTreeFile(page, 'index.ts', /index\.ts, file/i);
    await expect.poll(() => tauriHost.getInvocations('read_file').map((call) => call.args.path)).toContain(INDEX);

    await appendInMonaco(page, 'export const EDITED = 1;');
    await expect(page.getByRole('tab', { name: /index\.ts, file/i })).toBeVisible();
    expect(tauriHost.getInvocations('write_file')).toHaveLength(0);

    await pressSave(page);
    await expect.poll(() => tauriHost.getInvocations('write_file').length).toBe(1);
    expect(tauriHost.getInvocations('write_file')[0]?.args).toMatchObject({
      path: INDEX, content: `${INDEX_SOURCE}export const EDITED = 1;`,
    });
    expect(tauriHost.state.workspace.files.get(INDEX)?.content).toBe(`${INDEX_SOURCE}export const EDITED = 1;`);
  });

  test('surfaces a failed save, keeps the edit, and saves again on retry', async ({ page, tauriHost }) => {
    await openFilesPanel(page);
    await expandTreeFolder(page, 'src');
    await openTreeFile(page, 'index.ts', /index\.ts, file/i);
    await appendInMonaco(page, 'export const RETRY = 2;');

    tauriHost.failNext('write_file', { code: 'fs_error', message: 'The repository file could not be saved.' });
    await pressSave(page);
    await expect(toasts(page).getByRole('alert').filter({ hasText: /could(n't| not) .*sav/i })).toBeVisible();
    expect(tauriHost.state.workspace.files.get(INDEX)?.content).toBe(INDEX_SOURCE);

    await pressSave(page);
    await expect.poll(() => tauriHost.getInvocations('write_file').length).toBe(2);
    expect(tauriHost.state.workspace.files.get(INDEX)?.content).toBe(`${INDEX_SOURCE}export const RETRY = 2;`);
    await expect(toasts(page).getByRole('alert').filter({ hasText: /could(n't| not) .*sav/i })).toHaveCount(0);
  });

  test('filters the tree with Search files', async ({ page }) => {
    await openFilesPanel(page);
    await page.getByRole('textbox', { name: 'Search files' }).fill('README');
    await expect(page.getByRole('button', { name: /^README\.md/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /^server\.log/ })).toHaveCount(0);
    await expect(page.getByText('No files match your search.')).toHaveCount(0);
  });

  test('toggles README.md between rendered preview and Markdown source', async ({ page }) => {
    await openFilesPanel(page);
    await openTreeFile(page, 'README.md', /README\.md, markdown document/i);

    await expect(page.getByRole('heading', { name: 'Exec Monorepo' })).toBeVisible();
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await expect(page.getByText('# Exec Monorepo')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Exec Monorepo' })).toHaveCount(0);

    await page.getByRole('button', { name: 'Preview', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Exec Monorepo' })).toBeVisible();
    await expect(page.getByText('# Exec Monorepo')).toHaveCount(0);
  });

  test('renders Mermaid diagrams in Markdown through Pele with zoom, fullscreen, inline code edit, built-in browser links, and syntax error reporting', async ({ page, tauriHost }) => {
    const readme = tauriHost.state.workspace.files.get(`${WORKTREE}/README.md`)!;
    readme.content = [
      '# Exec Monorepo',
      '',
      'See [Exec Architecture](https://docs.exec.test/architecture) for details.',
      '',
      'Inline math $E = mc^2$ and chemical combustion $\\ce{CH4 + 2O2 -> CO2 + 2H2O}$.',
      '',
      '$$',
      '\\int_{-\\infty}^{\\infty} e^{-x^2} \\, dx = \\sqrt{\\pi}',
      '$$',
      '',
      '```chem',
      '2H2 + O2 -> 2H2O',
      '```',
      '',
      '```ts',
      'export const PLANCK_CONSTANT = 6.626e-34;',
      '```',
      '',
      '~~~mermaid',
      'flowchart LR',
      '  A[Markdown Source] --> B[Pele SVG]',
      '~~~',
      '',
      '```mermaid',
      'flowchart TD',
      '  Broken -->',
      '```',
      '',
    ].join('\n');

    await openFilesPanel(page);
    await openTreeFile(page, 'README.md', /README\.md, markdown document/i);

    const canvases = page.locator('.cm-mermaid-canvas');
    await expect(canvases).toHaveCount(2);

    const firstCanvas = canvases.first();
    const flowchartSvg = firstCanvas.locator('svg.pele.pele-flowchart');
    await expect(flowchartSvg).toBeVisible();
    await expect(flowchartSvg).toContainText('Pele SVG');

    const initialWidth = await flowchartSvg.evaluate((el: SVGSVGElement) => Number.parseFloat(el.style.width));
    await firstCanvas.getByRole('button', { name: 'Zoom in', exact: true }).click();
    await expect.poll(() => flowchartSvg.evaluate((el: SVGSVGElement) => Number.parseFloat(el.style.width))).toBeGreaterThan(initialWidth);

    await firstCanvas.getByRole('button', { name: 'Reset zoom and pan', exact: true }).click();
    await expect.poll(async () => {
      const resetWidth = await flowchartSvg.evaluate((el: SVGSVGElement) => Number.parseFloat(el.style.width));
      return Math.abs(resetWidth - initialWidth) < 1;
    }).toBe(true);

    await firstCanvas.getByRole('button', { name: 'Edit code', exact: true }).click();
    await expect(firstCanvas).toHaveClass(/is-editing/);
    const inlineEditor = firstCanvas.locator('.cm-mermaid-canvas-editor .cm-content');
    await expect(inlineEditor).toBeVisible();
    await inlineEditor.click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.insertText('~~~mermaid\nflowchart LR\n  A[Markdown Source] --> B[Live Pele]\n~~~');
    await expect(flowchartSvg).toContainText('Live Pele');
    await firstCanvas.getByRole('button', { name: 'Preview', exact: true }).click();
    await expect(firstCanvas).not.toHaveClass(/is-editing/);

    await firstCanvas.getByRole('button', { name: 'Open in fullscreen', exact: true }).click();
    const fullscreen = page.locator('.cm-mermaid-fullscreen');
    await expect(fullscreen).toBeVisible();
    await expect(fullscreen.locator('svg.pele.pele-flowchart')).toContainText('Live Pele');
    await page.keyboard.press('Tab');
    expect(await fullscreen.evaluate((el) => el.contains(document.activeElement))).toBe(true);
    await page.keyboard.press('Escape');
    await expect(fullscreen).toHaveCount(0);

    const errorCanvas = canvases.nth(1);
    const errorStatus = errorCanvas.locator('.cm-mermaid-canvas-error[role="status"]');
    await expect(errorStatus).toBeVisible();
    await expect(errorStatus).toContainText('Can’t draw this diagram');
    await expect(errorStatus).toContainText('Parse error');

    await expect(page.locator('.exec-doc-math-inline .katex')).toHaveCount(2);
    await expect(page.locator('.exec-doc-math-block .katex')).toHaveCount(2);
    const codePreview = page.locator('.exec-doc-codeblock');
    await expect(codePreview).toBeVisible();
    await expect(codePreview.locator('.exec-doc-codeblock-lang')).toHaveText('TypeScript');
    await expect(codePreview.locator('.monaco-editor')).toBeVisible();
    await expect(codePreview.locator('.monaco-editor')).toContainText('PLANCK_CONSTANT');

    await page.getByRole('link', { name: 'Exec Architecture' }).click();
    await expect.poll(() => tauriHost.getInvocations('browser_create').length).toBe(1);
    expect(tauriHost.getInvocations('browser_create')[0]!.args).toMatchObject({
      url: 'https://docs.exec.test/architecture',
    });
    expect(tauriHost.getInvocations('plugin:opener|open_url')).toHaveLength(0);

    const promptInput = page.getByPlaceholder('Ask an agent to edit README.md...');
    await expect(promptInput).toBeVisible();
    await promptInput.fill('Add architecture notes to README.md');
    await promptInput.press('Enter');

    await expect.poll(() => tauriHost.getInvocations('document_harness_session_send').length).toBe(1);
    const sessionId = String(tauriHost.getInvocations('document_harness_session_send')[0]!.args.session_id);
    await emitHarnessEvent(tauriHost, { kind: 'turn', nativeTurnId: 'native_doc-turn-1', status: 'completed' }, { sessionId, turnId: 'doc-turn-1' });
    await expect(page.getByRole('heading', { name: 'Agent Update' })).toBeVisible();
  });

  test('searches server.log in LargeFileView and jumps to a result', async ({ page, tauriHost }) => {
    await openFilesPanel(page);
    await openTreeFile(page, 'server.log', /server\.log/i);
    await expect.poll(() => tauriHost.getInvocations('read_file_range').length).toBeGreaterThan(0);
    await expect(page.getByText('Read-only large file')).toBeVisible();

    await page.getByRole('textbox', { name: 'Search in file' }).fill('line_77 ');
    await page.getByRole('main').getByRole('button', { name: 'Search', exact: true }).click();

    await expect.poll(() => tauriHost.getInvocations('search_large_file').length).toBe(1);
    expect(tauriHost.getInvocations('search_large_file')[0]?.args).toMatchObject({
      path: `${WORKTREE}/server.log`, query: 'line_77', cursor: 0,
    });
    const results = page.getByLabel('Search results').getByRole('button');
    await expect(results).toHaveCount(1);
    await expect(results.first()).toContainText('line_77 request completed');
    await results.first().click();
    await expect.poll(() => tauriHost.getInvocations('read_file_range').length).toBeGreaterThan(1);
  });

  test('opens the modified file from Changes in a rendered DiffView', async ({ page, tauriHost }) => {
    await openFilesPanel(page);
    await page.getByRole('button', { name: 'Changes', exact: true }).click();
    await expect.poll(() => tauriHost.getInvocations('git_workspace_snapshot').length).toBeGreaterThan(0);

    await page.getByLabel('Source control', { exact: true }).getByRole('button', { name: 'index.ts', exact: true }).click();
    await expect.poll(() => tauriHost.getInvocations('git_file_head').length).toBeGreaterThan(0);
    await expect(page.getByRole('navigation', { name: 'File path' })).toContainText('index.ts');
    await expect(page.getByRole('button', { name: 'Diff', exact: true })).toBeVisible();
    await expect(page.locator('.monaco-diff-editor')).toBeVisible();
    const diff = page.locator('.monaco-diff-editor');
    await expect(diff).toContainText("'Old Exec'");
    await expect(diff).toContainText("'Exec Console'");
    // Inserted and deleted line decorations prove the diff computed, so language workers have settled.
    await expect(diff.locator('.line-insert').first()).toBeVisible();
    await expect(diff.locator('.line-delete').first()).toBeVisible();
  });

  test('creates, saves and renames a file, then cancels and retries moving it to Trash', async ({ page, tauriHost }) => {
    await openFilesPanel(page);
    await fileAction(page, 'README.md', 'New File');
    await nameEntry(page, 'New File', 'acceptance.ts');
    await expect(page.getByRole('dialog', { name: 'New File', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'acceptance.ts', exact: true })).toBeVisible();
    await expect(page.getByRole('tab', { name: /acceptance\.ts, file/i })).toHaveAttribute('aria-selected', 'true');
    expect(tauriHost.getInvocations('create_workspace_entry')[0]!.args).toEqual({
      thread_id: 'wt-main', parent_path: WORKTREE, name: 'acceptance.ts', kind: 'file',
    });
    const content = 'export const CREATED = true;';
    await appendInMonaco(page, content);
    await pressSave(page);
    await expect.poll(() => tauriHost.state.workspace.files.get(`${WORKTREE}/acceptance.ts`)?.content).toBe(content);
    expect(tauriHost.getInvocations('write_file')[0]!.args).toEqual({
      path: `${WORKTREE}/acceptance.ts`, content, expected_modified_at: tauriHost.state.nowMs,
    });
    await fileAction(page, 'acceptance.ts', 'Rename');
    await nameEntry(page, 'Rename', 'renamed-acceptance.ts');
    await expect(page.getByRole('button', { name: 'acceptance.ts', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'renamed-acceptance.ts', exact: true })).toBeVisible();
    await expect(page.getByRole('tab', { name: /renamed-acceptance\.ts, file/i })).toHaveAttribute('aria-selected', 'true');
    expect(tauriHost.getInvocations('rename_workspace_entry')[0]!.args).toEqual({
      thread_id: 'wt-main', path: `${WORKTREE}/acceptance.ts`, name: 'renamed-acceptance.ts',
    });
    expect(tauriHost.state.workspace.files.has(`${WORKTREE}/acceptance.ts`)).toBe(false);
    expect(tauriHost.state.workspace.files.get(`${WORKTREE}/renamed-acceptance.ts`)?.content).toBe(content);
    await fileAction(page, 'renamed-acceptance.ts', 'Delete');
    const trash = page.getByRole('dialog', { name: 'Move to Trash?', exact: true });
    await trash.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(trash).toHaveCount(0);
    expect(tauriHost.getInvocations('trash_workspace_entry')).toHaveLength(0);
    await expect(page.getByRole('button', { name: 'renamed-acceptance.ts', exact: true })).toBeVisible();
    await fileAction(page, 'renamed-acceptance.ts', 'Delete');
    tauriHost.failNext('trash_workspace_entry', { code: 'fs_error', message: 'The item could not be moved to Trash.', retryable: true });
    await trash.getByRole('button', { name: 'Move to Trash', exact: true }).click();
    await expect(toasts(page).getByRole('alert')).toHaveText("Couldn't complete that action. Try again.");
    expect(tauriHost.state.workspace.files.has(`${WORKTREE}/renamed-acceptance.ts`)).toBe(true);
    await trash.getByRole('button', { name: 'Move to Trash', exact: true }).click();
    await expect(trash).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'renamed-acceptance.ts', exact: true })).toHaveCount(0);
    await expect(page.getByRole('tab', { name: /renamed-acceptance\.ts, file/i })).toHaveCount(0);
    expect(tauriHost.state.workspace.files.has(`${WORKTREE}/renamed-acceptance.ts`)).toBe(false);
    expect(tauriHost.getInvocations('trash_workspace_entry').at(-1)!.args).toEqual({ thread_id: 'wt-main', path: `${WORKTREE}/renamed-acceptance.ts` });
  });

  test('opens a PDF through its document capability and renders decoded page pixels', async ({ page, tauriHost }) => {
    const pdf = await installPdfDocument(page, tauriHost, `${WORKTREE}/architecture.pdf`);
    await openFilesPanel(page);
    const received = page.waitForResponse((response) => response.url().endsWith(`/__e2e_document__/${pdf.capabilityId}`));
    await openTreeFile(page, 'architecture.pdf', /architecture\.pdf/i);
    const response = await received;
    expect(response.status()).toBe(206);
    expect(response.headers()['accept-ranges']).toBe('bytes');
    expect(response.headers()['content-range']).toBe(`bytes 0-${pdf.bytes.length - 1}/${pdf.bytes.length}`);
    expect(await response.body()).toEqual(pdf.bytes);
    await expect(page.getByText('1 page', { exact: true })).toBeVisible();
    const document = page.getByRole('document', { name: 'architecture.pdf', exact: true });
    await expect(document).toBeVisible();
    const canvas = document.locator('canvas');
    await expect.poll(() => canvas.evaluate((element: HTMLCanvasElement) => {
      if (!element.width || !element.height) return false;
      const context = element.getContext('2d')!;
      const center = context.getImageData(Math.floor(element.width / 2), Math.floor(element.height / 2), 1, 1).data;
      const corner = context.getImageData(4, 4, 1, 1).data;
      return center[0] === 0 && center[1] === 0 && center[2] === 0 && center[3] === 255
        && corner[0] === 255 && corner[1] === 255 && corner[2] === 255;
    })).toBe(true);
    expect(tauriHost.getInvocations('open_document')[0]!.args).toEqual({ path: `${WORKTREE}/architecture.pdf` });
    await page.getByRole('button', { name: 'Close architecture.pdf', exact: true }).click();
    await expect.poll(() => tauriHost.getInvocations('close_document').map((call) => call.args)).toContainEqual({ capability_id: pdf.capabilityId });
  });
});
