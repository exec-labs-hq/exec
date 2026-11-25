import { seedEditorCut } from '../fixtures/editor-timeline.js';
import { expect, test } from '../fixtures/test.js';
import { openMainWorktree } from './studio-helpers.js';

test('edits an Agent Relay scene, restores the master position, and exports the entire video', async ({ page, tauriHost }, testInfo) => {
  const jobId = 'export-agent-relay-scene';
  tauriHost.overrideCommand('studio_export_start', async () => ({ jobId }));
  await page.setViewportSize({ width: 1280, height: 800 });
  await openMainWorktree(page);
  await page.getByRole('button', { name: 'New workspace tab' }).first().click();
  await page.getByRole('menuitem', { name: 'New editor', exact: true }).click();
  const editor = page.getByTestId('editor-view');
  const projectId = await seedEditorCut(editor, tauriHost, 'agent-relay');

  const masterTime = editor.getByTestId('timeline-time-readout');
  const masterClip = editor.getByRole('button', { name: /^Focus on a request,/ });
  await masterClip.click();
  const open = editor.getByRole('button', { name: 'Open scene', exact: true });
  await expect(open).toBeVisible();
  await editor.getByRole('button', { name: 'Next frame', exact: true }).click();
  await expect(masterTime).toContainText('00:00:01');
  const before = await masterTime.innerText();
  await open.click();

  const scene = editor.getByTestId('scene-editor');
  await expect(scene.getByRole('group', { name: 'Scene stage' })).toBeInViewport({ ratio: 0.99 });
  const timeline = scene.getByRole('region', { name: 'Scene timeline' });
  const properties = scene.getByRole('complementary', { name: 'Layer properties' });
  const headline = properties.getByRole('textbox', { name: 'Headline', exact: true });
  await timeline.getByRole('button', { name: 'Headline', exact: true }).click();
  await headline.fill('Decide together.');
  await headline.press('Enter');
  await expect(headline).toHaveValue('Decide together.');

  await timeline.getByRole('button', { name: 'Review card', exact: true }).click();
  await expect(headline).toHaveCount(0);
  const entrance = properties.getByRole('spinbutton', { name: 'Start frame', exact: true });
  await expect(entrance).toHaveValue('46');
  const trim = timeline.getByRole('button', { name: 'Trim start of Review card', exact: true });
  await trim.press('Shift+ArrowRight');
  await expect(entrance).not.toHaveValue('46');
  const newEntrance = await entrance.inputValue();
  expect(Number(newEntrance)).toBeGreaterThan(46);

  const sceneTime = scene.getByLabel('Scene time', { exact: true });
  const localTime = await sceneTime.innerText();
  const play = scene.getByRole('button', { name: 'Play scene', exact: true });
  const sceneBox = (await scene.boundingBox())!;
  const playBox = (await play.boundingBox())!;
  expect(Math.abs(playBox.x + playBox.width / 2 - sceneBox.x - sceneBox.width / 2)).toBeLessThan(1);
  await play.click();
  await expect(sceneTime).not.toHaveText(localTime);
  await scene.getByRole('button', { name: 'Pause scene', exact: true }).click();
  await timeline.getByRole('slider', { name: 'Scene playhead' }).press('End');
  await expect(scene.getByRole('button', { name: 'Select Review card on stage' })).toBeVisible();
  await scene.screenshot({ path: testInfo.outputPath('agent-relay-scene.png') });
  await scene.getByRole('button', { name: 'Main timeline', exact: true }).click();
  await expect(masterTime).toHaveText(before);
  await expect(masterClip).toBeFocused();

  await masterClip.press('Enter');
  await timeline.getByRole('button', { name: 'Review card', exact: true }).click();
  await expect(entrance).toHaveValue(newEntrance);
  await scene.getByRole('button', { name: 'Main timeline', exact: true }).click();

  const exportButton = editor.getByRole('button', { name: 'Export video', exact: true });
  await exportButton.click();
  const exportDialog = page.getByRole('dialog', { name: 'Export video', exact: true });
  await exportDialog.getByRole('textbox', { name: 'Export file name' }).fill('Agent Relay revised');
  await exportDialog.getByTestId('export-submit').click();
  await expect.poll(() => tauriHost.getInvocations('studio_export_start').at(-1)?.args).toMatchObject({ name: 'Agent Relay revised' });
  await expect(exportDialog.getByTestId('export-progress')).toBeVisible();
  await tauriHost.emit('studio://export', {
    jobId, projectId, state: 'done', pct: 100,
    output: { projectId, handle: 'a'.repeat(64), fileName: 'agent-relay-revised.mp4',
      bytes: 4_000_000, durationMs: 16_000, planHash: '0'.repeat(64) },
  });
  await expect(exportDialog.getByText('Export ready', { exact: true })).toBeVisible();
  const rendered = await tauriHost.studio.call('timeline.compile_look', { projectId });
  expect(rendered).toMatchObject({ durationF: 480, html: expect.stringContaining('Decide together.') });
});

test('creates a scene from the cut and adds a shape and a transform keyframe manually', async ({ page, tauriHost }) => {
  await openMainWorktree(page);
  await page.getByRole('button', { name: 'New workspace tab' }).first().click();
  await page.getByRole('menuitem', { name: 'New editor', exact: true }).click();
  const editor = page.getByTestId('editor-view');
  await editor.getByRole('button', { name: 'Add to cut' }).click();
  await page.getByRole('menuitem', { name: 'Scene', exact: true }).click();
  const clip = editor.getByRole('button', { name: /^Editable Scene,/ });
  await clip.dblclick();

  const scene = editor.getByTestId('scene-editor');
  await scene.getByRole('button', { name: 'Shape', exact: true }).click();
  const timeline = scene.getByRole('region', { name: 'Scene timeline' });
  const ruler = timeline.getByRole('slider', { name: 'Scene playhead' });
  await expect(timeline.getByRole('button', { name: 'Rectangle', exact: true })).toBeVisible();
  await ruler.press('ArrowRight');
  await ruler.press('ArrowRight');
  await scene.getByRole('button', { name: 'Add keyframe', exact: true }).click();
  await expect(timeline.getByRole('button', { name: 'Rectangle keyframe at 00:00:02' })).toBeVisible();

  const scale = scene.getByRole('spinbutton', { name: 'Scale', exact: true });
  await scale.fill('1.5');
  await scale.press('Enter');
  await expect(scale).toHaveValue('1.5');
  const record = [...tauriHost.studio.projectsById.values()].find((project) => project.editor);
  const saved = await tauriHost.studio.call('timeline.read', { projectId: record!.projectId });
  expect(saved).toMatchObject({ clips: [{ scene: { layers: [expect.anything(), {
    kind: 'shape', keyframes: [{ scale: 1 }, { scale: 1.5 }],
  }] } }] });
});

test('shows sub-second clip timing on the main ruler while trimming', async ({ page }, testInfo) => {
  await openMainWorktree(page);
  await page.getByRole('button', { name: 'New workspace tab' }).first().click();
  await page.getByRole('menuitem', { name: 'New editor', exact: true }).click();
  const editor = page.getByTestId('editor-view');
  await editor.getByRole('button', { name: 'Add to cut' }).click();
  await page.getByRole('menuitem', { name: 'Scene', exact: true }).click();
  const clip = editor.getByRole('button', { name: /^Editable Scene,/ });
  const ruler = editor.getByRole('slider', { name: 'Timeline ruler' });
  await expect(clip).toBeVisible();

  const trim = async (edge: 'start' | 'end', deltaPx: number) => {
    const handle = await clip.locator(`[data-trim-edge="${edge}"]`).boundingBox();
    if (!handle) throw new Error(`Missing ${edge} trim handle`);
    const x = handle.x + handle.width / 2;
    const y = handle.y + handle.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + deltaPx, y);
  };
  const timing = ruler.getByTestId('timeline-drag-timing');
  await trim('start', 12); // 6 frames at the default 2px per frame.
  await expect(timing).toHaveText('Start 0.200s End 4.000s');
  await page.mouse.up();
  await expect(timing).toHaveCount(0);
  await expect(clip).toHaveAttribute('aria-label', /3\.8 seconds/);

  await trim('end', -216); // 4.000s to 0.400s at 30 fps.
  await expect(timing).toHaveText('Start 0.200s End 0.400s');
  await expect(ruler.getByTestId('timeline-drag-marker')).toHaveCSS('left', '24px');
  const tracks = editor.getByTestId('timeline-track-list');
  await tracks.screenshot({ path: testInfo.outputPath('sub-second-trim.png') });
  await page.locator('html').evaluate((root) => { root.dataset.theme = 'light'; });
  await tracks.screenshot({ path: testInfo.outputPath('sub-second-trim-light.png') });
  await page.mouse.up();
  await expect(timing).toHaveCount(0);
  await expect(clip).toHaveAttribute('aria-label', /0\.2 seconds/);
});
