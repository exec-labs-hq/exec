import { join } from 'node:path';
import { readFile, stat } from 'node:fs/promises';
import type { Locator, Page } from '@playwright/test';
import { expect, test } from '../fixtures/test.js';
import { createCanvas, openMainWorktree } from './studio-helpers.js';

const surface = (page: Page) => page.getByLabel('Canvas drawing surface', { exact: true });
const chrome = (page: Page) => page.getByLabel('Canvas chrome', { exact: true });
const tools = (pane: Locator) => pane.getByRole('toolbar', { name: 'Canvas tools' });
const moreTools = (pane: Locator) => pane.getByRole('group', { name: 'More Canvas tools and options' });
const empty = (pane: Locator) => pane.getByLabel('Empty canvas', { exact: true });
const captureDir = process.env.EXEC_CANVAS_QA_CAPTURE_DIR;
const actor = 'agent:canvas-e2e';
type StrokePoints = [[number, number], ...Array<[number, number]>];

test('draws on Canvas with an agent, exports the page and reopens the same saved document', async ({ page, tauriHost }) => {
  await openMainWorktree(page);
  await createCanvas(page);
  const pane = chrome(page);
  const board = surface(page);
  await expect(empty(pane)).toBeVisible();
  expect(tauriHost.getInvocations('studio_project_create').at(-1)?.args).toMatchObject({ title: 'Untitled canvas', draft: true });
  if (captureDir) {
    await setTheme(page, 'dark');
    await pane.screenshot({ path: join(captureDir, 'canvas-empty-dark.png'), scale: 'css' });
  }
  await hideLayers(pane);

  await tools(pane).getByRole('button', { name: 'Freehand (D)', exact: true }).click();
  await expect(tools(pane).getByRole('button', { name: 'Freehand (D)', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await drag(page, board, [[0.18, 0.24], [0.29, 0.18], [0.42, 0.27], [0.55, 0.19]]);
  await expect(empty(pane)).toBeHidden();

  await board.focus();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(empty(pane)).toBeVisible();
  await expect(async () => { // the host reports redo just after the overlay returns; repeats are safe
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await expect(empty(pane)).toBeHidden({ timeout: 1_000 });
  }).toPass({ timeout: 10_000 });
  // Feed the real Studio host an editing transaction while the person's editor is open.
  const record = [...tauriHost.studio.projectsById.values()][0]!;
  const projectId = record.projectId;
  const drawing = () => tauriHost.studio.call('tool.call', {
    projectId, actor, tool: 'read_drawing', args: {}, expect: 'read',
  });
  await expect.poll(async () => (await drawing()).elements).toMatchObject([{ kind: 'freehand' }]);
  const scene = await drawing();
  await tauriHost.studio.call('tool.call', {
    projectId, actor, tool: 'edit_drawing', expect: 'write',
    args: { base_revision: scene.revision, operations: [
      { op: 'create', kind: 'rectangle', x: 100, y: 100, width: 120, height: 70 },
    ] },
  });
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(async () => (await drawing()).elements).toMatchObject([{ kind: 'rectangle' }]);
  await expect(empty(pane)).toBeHidden();

  await board.focus();
  await page.keyboard.press('a');
  await tools(pane).getByRole('button', { name: 'More Canvas tools', exact: true }).click();
  await expect(moreTools(pane).getByRole('button', { name: 'Arrow (A)', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await moreTools(pane).getByRole('button', { name: 'Arrow (A)', exact: true }).click();
  await pane.getByRole('button', { name: 'Canvas actions' }).click();
  await page.getByRole('menuitem', { name: 'Export page as PNG', exact: true }).click();
  await expect.poll(() => tauriHost.getInvocations('studio_export_png').at(-1)?.args)
    .toMatchObject({ page_id: expect.any(String), scale: 2 });

  const draftDir = record.projectDir;
  const title = 'Drawing review flow';
  await pane.getByRole('button', { name: 'Save canvas', exact: true }).click();
  const input = pane.getByRole('textbox', { name: 'Canvas title' });
  await expect(input).toBeVisible();
  await input.fill(title);
  await input.press('Enter');
  await expect(pane.getByRole('button', { name: title, exact: true })).toBeVisible();
  await pane.getByRole('button', { name: 'Save canvas', exact: true }).click();
  await expect(pane.getByRole('button', { name: 'Canvas saved', exact: true })).toBeVisible();
  await expect(stat(draftDir)).rejects.toMatchObject({ code: 'ENOENT' });
  const manifest = JSON.parse(await readFile(join(record.projectDir, 'canvas.json'), 'utf8'));
  expect(manifest).toMatchObject({ id: projectId, title });
  expect(manifest).not.toHaveProperty('presentation');

  await page.getByRole('button', { name: `Close ${title}`, exact: true }).click();
  await expect(page.getByRole('region', { name: title, exact: true })).toBeHidden();
  await createCanvas(page);
  await pane.getByRole('button', { name: 'Open Canvas', exact: true }).click();
  const picker = page.getByRole('dialog', { name: 'Open Canvas', exact: true });
  await picker.getByRole('button', { name: title }).click();
  await expect(picker).toBeHidden();
  const reopened = page.getByRole('region', { name: title, exact: true });
  await expect(tools(reopened)).toBeVisible();
  await expect(empty(reopened)).toBeHidden();
  expect(tauriHost.studio.projectsById.get(projectId)?.title).toBe(title);
});

test('creates a private Canvas from a Bot and sends its stable ID with the prompt', async ({ page, tauriHost }) => {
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
  const pane = chrome(page);
  await expect(tools(pane)).toBeVisible();
  const created = tauriHost.getInvocations('studio_project_create').at(-1)!.args;
  expect(created).toMatchObject({ title: 'Untitled canvas', draft: true });
  expect(created.thread_id).not.toBe('wt-main');
  const record = [...tauriHost.studio.projectsById.values()][0]!;
  await pane.getByRole('button', { name: 'Try a prompt', exact: true }).click();
  const composer = page.getByRole('form', { name: 'Prompt composer' });
  await composer.getByRole('textbox', { name: 'Task for coding agent' }).fill('Draw a two-step flow.');
  await composer.getByRole('button', { name: 'Send task', exact: true }).click();
  await expect.poll(() => tauriHost.getInvocations('harness_session_send').at(-1)?.args).toBeDefined();
  const request = tauriHost.getInvocations('harness_session_send').at(-1)!.args;
  expect(JSON.stringify(request)).toContain(record.projectId);
  expect(JSON.stringify(request)).toContain('edit_drawing');
  expect(tauriHost.getInvocations('studio_project_publish_draft')).toHaveLength(0);
});

async function drag(page: Page, board: Locator, points: StrokePoints) {
  const box = await board.boundingBox();
  if (!box) throw new Error('Canvas drawing surface is missing.');
  const [[x, y], ...rest] = points;
  await page.mouse.move(box.x + box.width * x, box.y + box.height * y);
  await page.mouse.down();
  try {
    for (const [px, py] of rest) {
      await page.mouse.move(box.x + box.width * px, box.y + box.height * py, { steps: 5 });
    }
  } finally {
    await page.mouse.up();
  }
}

test('draws beside and inside a frame, binds an arrow and styles a stroke', async ({ page, tauriHost }) => {
  await openMainWorktree(page);
  await createCanvas(page);
  const pane = chrome(page);
  const toolbar = tools(pane);
  const board = surface(page);
  await hideLayers(pane);
  const syncs = () => tauriHost.getInvocations('studio_sync_push').length;
  const draw = async (points: StrokePoints) => {
    const previously = syncs();
    await drag(page, board, points);
    await expect.poll(syncs).toBeGreaterThan(previously);
  };
  const choose = async (shortcut: string) => {
    await board.focus();
    await page.keyboard.press(shortcut);
  };
  await toolbar.getByRole('button', { name: 'Frame (F)', exact: true }).click();
  await draw([[0.15, 0.25], [0.41, 0.57]]);
  await choose('r');
  await draw([[0.58, 0.31], [0.77, 0.48]]);

  await toolbar.getByRole('button', { name: 'Freehand (D)' }).click();
  const selector = toolbar.getByRole('button', { name: 'More Canvas tools', exact: true });
  await selector.click();
  await moreTools(pane).getByRole('group', { name: 'Drawing style' }).getByRole('button', { name: 'Blue stroke' }).click();
  await draw([[0.21, 0.34], [0.25, 0.39], [0.32, 0.33]]);
  await choose('d');
  await draw([[0.18, 0.7], [0.25, 0.75], [0.36, 0.68]]);

  await choose('a');
  await draw([[0.40, 0.40], [0.49, 0.40], [0.60, 0.40]]);
  await pane.getByRole('button', { name: 'Inspector panel', exact: true }).click();
  const weight = pane.getByLabel('Stroke 1 weight', { exact: true });
  await weight.fill('4');
  await weight.press('Enter');

  const projectId = [...tauriHost.studio.projectsById.keys()][0]!;
  const inspect = () => tauriHost.studio.call('tool.call', { projectId, actor, tool: 'read_drawing', args: {}, expect: 'read' });
  await expect.poll(async () => {
    const response = await inspect();
    return (response.elements as Array<{ kind: string }>).map(element => element.kind).sort();
  }).toEqual(['arrow', 'frame', 'freehand', 'freehand', 'rectangle']);
  const response = await inspect();
  const elements = response.elements as Array<{ id: string; kind: string; parent: string | null }>;
  const [frame, rectangle] = ['frame', 'rectangle'].map(kind => elements.find(element => element.kind === kind)!) as [typeof elements[number], typeof elements[number]];
  const primary = (await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--primary'))).trim().toUpperCase(); // "Blue stroke" follows the theme
  expect(elements).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind: 'freehand', parent: frame.id, style: expect.objectContaining({ stroke: primary }) }),
    expect.objectContaining({ kind: 'freehand', parent: null }),
    expect.objectContaining({ kind: 'arrow', start_binding: frame.id, end_binding: rectangle.id }),
  ]));
  await expect.poll(async () => {
    const afterStyle = await inspect();
    return (afterStyle.elements as Array<{ kind: string; style?: { stroke_width?: number } }>).find(element => element.kind === 'arrow')?.style?.stroke_width;
  }).toBe(4);
  await pane.getByRole('button', { name: 'Inspector panel', exact: true }).click();
  await setTheme(page, 'dark');
  await fitCanvas(pane);
  if (captureDir) await pane.screenshot({ path: join(captureDir, 'canvas-tools-closed-dark.png'), scale: 'css' });

  await page.setViewportSize({ width: 1000, height: 680 });
  await setTheme(page, 'light');
  await fitCanvas(pane);
  await expect.poll(async () => (await pane.boundingBox())?.width ?? Infinity).toBeLessThan(580);
  await expect(toolbar.locator('button[aria-expanded]')).toHaveCount(1);
  await expect(toolbar.getByRole('button', { name: 'Freehand (D)' })).toBeVisible();
  await choose('a');
  await selector.click();
  const options = moreTools(pane);
  await expect(options.getByRole('button', { name: 'Arrow (A)' })).toBeVisible();
  await expect(options.getByRole('button', { name: 'Diamond' })).toBeVisible();
  const keepTool = options.getByRole('group', { name: 'Drawing', exact: true }).getByRole('button', { name: 'Keep tool active' });
  await expect(keepTool).toHaveAttribute('aria-pressed', 'false');
  for (const title of ['Shapes', 'Drawing']) {
    const heading = options.getByText(title, { exact: true });
    await expect(heading).toHaveCSS('text-transform', 'none');
  }
  const [panelBounds, paneBounds, toolbarBounds, dividerBounds] = await Promise.all([
    options.boundingBox(), pane.boundingBox(), toolbar.boundingBox(), options.getByRole('separator').boundingBox(),
  ]);
  expect(dividerBounds!.x).toBeCloseTo(panelBounds!.x + 1);
  expect(dividerBounds!.width).toBeCloseTo(panelBounds!.width - 2);
  expect(panelBounds!.x).toBeGreaterThanOrEqual(paneBounds!.x);
  expect(panelBounds!.x + panelBounds!.width).toBeLessThanOrEqual(paneBounds!.x + paneBounds!.width);
  expect(panelBounds!.y).toBeGreaterThanOrEqual(paneBounds!.y);
  expect(panelBounds!.y + panelBounds!.height).toBeLessThan(toolbarBounds!.y);
  if (captureDir) await pane.screenshot({ path: join(captureDir, 'canvas-tools-open-light.png'), scale: 'css' });
  await keepTool.click();
  await expect(keepTool).toHaveAttribute('aria-pressed', 'true');
  await selector.press('ArrowDown');
  await expect(options.getByRole('button', { name: 'Rectangle (R)' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(options).toBeHidden();
  await expect(selector).toBeFocused();
});

async function hideLayers(pane: Locator) {
  const toggle = pane.getByRole('button', { name: 'Layers panel', exact: true });
  if (await toggle.getAttribute('aria-pressed') === 'true') await toggle.click();
}

async function fitCanvas(pane: Locator) {
  await pane.getByRole('button', { name: 'Canvas zoom', exact: true }).click();
  await pane.getByRole('button', { name: 'Zoom to fit', exact: true }).click();
}

async function setTheme(page: Page, theme: 'dark' | 'light') {
  await page.evaluate((value) => { document.documentElement.dataset.theme = value; }, theme);
}

test('inserts editable diagrams and a web link card, then clears and restores the current page', async ({ page, tauriHost }) => {
  await openMainWorktree(page);
  await createCanvas(page);
  const pane = chrome(page);
  const menu = async (name: string) => {
    await pane.getByRole('button', { name: 'Canvas actions', exact: true }).click();
    await page.getByRole('menuitem', { name, exact: true }).click();
  };
  const projectId = [...tauriHost.studio.projectsById.keys()][0]!;
  const inspect = () => tauriHost.studio.call('tool.call', { projectId, actor, tool: 'read_drawing', args: { limit: 50 }, expect: 'read' });
  const insert = async (source: string) => {
    await menu('Insert diagram or link');
    const dialog = page.getByRole('dialog', { name: 'Insert into Canvas' });
    await dialog.getByRole('textbox', { name: 'Mermaid source' }).fill(source);
    await dialog.getByRole('button', { name: 'Insert diagram', exact: true }).click();
    await expect(dialog).toBeHidden();
  };
  await insert('flowchart LR\n  A[Draft] --> B{Approved?}');
  await expect.poll(async () => (await inspect()).elements).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind: 'text', text: 'Approved?' }),
    expect.objectContaining({ kind: 'arrow', start_binding: expect.any(String), end_binding: expect.any(String) }),
  ]));
  await insert('sequenceDiagram\n  Alice->>Bob: Hello');
  await expect.poll(async () => (await inspect()).elements).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind: 'text', text: 'Hello' }),
  ]));

  await menu('Insert diagram or link');
  const link = page.getByRole('dialog', { name: 'Insert into Canvas' });
  await link.getByRole('radio', { name: 'Web link', exact: true }).click();
  await link.getByRole('textbox', { name: 'Website URL' }).fill('https://example.com/reference');
  await link.getByRole('button', { name: 'Insert link card', exact: true }).click();
  await expect(link).toBeHidden();
  await expect.poll(async () => (await inspect()).elements).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind: 'link', url: 'https://example.com/reference' }),
  ]));

  await menu('Clear page');
  const clear = page.getByRole('dialog', { name: 'Clear this page?' });
  await clear.getByRole('button', { name: 'Clear page', exact: true }).click();
  await expect.poll(async () => (await inspect()).elements).toEqual([]);
  await surface(page).focus();
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(async () => (await inspect()).elements).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind: 'link' }),
  ]));
});
