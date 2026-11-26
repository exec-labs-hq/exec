import { expect, test } from '../fixtures/test.js';
import { createCanvas, openMainWorktree } from './studio-helpers.js';
import { beginVoice, generationId, openEditor, readyVoice, registerAudio, studioClient, voice } from './support/editor-audio.js';

test.setTimeout(90_000);

test('a failed image request shows a rounded failed card', async ({ page, tauriHost }, info) => {
  await openMainWorktree(page);
  await createCanvas(page);
  const projectId = [...tauriHost.studio.projectsById.keys()][0]!;
  const clientId = (tauriHost.getInvocations('studio_project_open')[0]?.args as { client_id: string }).client_id;
  (tauriHost as typeof tauriHost & { setFailNextStudioGeneration(fail: boolean): void }).setFailNextStudioGeneration(true);
  const gen = (await tauriHost.invoke('console', 'studio_generate_image', {
    project_id: projectId, client_id: clientId, request: { prompt: 'Soft gradient hero', count: 2 },
  })) as { generationId: string };
  await expect.poll(async () => (await tauriHost.studio.call('generation.status', { projectId, generationId: gen.generationId })).state).toBe('failed');
  const retry = page.getByRole('button', { name: 'Retry generation' }).first();
  await expect(retry).toHaveCSS('opacity', '0');
  const surface = page.getByLabel('Canvas drawing surface', { exact: true });
  const box = (await surface.boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.35, box.y + box.height * 0.45);
  await page.mouse.move(box.x + box.width * 0.36, box.y + box.height * 0.46);
  await expect(retry).toHaveCSS('opacity', '1');
  await page.screenshot({ path: info.outputPath('failed-card.png') });
  await retry.click();
  await expect.poll(() => tauriHost.getInvocations('studio_generate_image').length).toBe(2);
});

test('a Canvas routes audio to the Editor instead of creating audio cards', async ({ page, tauriHost }) => {
  await openMainWorktree(page);
  await createCanvas(page);
  const client = studioClient(tauriHost);
  const { hash } = await registerAudio(client);
  await expect(client.call('media.place', {
    clientId: client.clientId, actor: client.actor, hashes: [hash],
  })).rejects.toMatchObject({ code: 'invalid_arguments', message: 'Add audio to an Editor timeline.' });
  await expect(client.call('generation.begin', {
    generationId, clientId: client.clientId, actor: client.actor, request: voice,
  })).rejects.toMatchObject({ code: 'invalid_arguments', message: 'Choose where to place the audio on the timeline.' });
});

test('voice generation becomes ready in the same Editor timeline clip', async ({ page, tauriHost }, info) => {
  const client = await openEditor(page, tauriHost);
  const clipId = await beginVoice(client);
  const track = client.editor.getByRole('row', { name: 'Voice 1', exact: true });
  const clip = track.locator(`[data-clip-id="${clipId}"]`);
  await expect(clip).toHaveAttribute('data-clip-state', 'pending');
  await expect(clip).toHaveAccessibleName(/generating$/i);

  const media = await registerAudio(client);
  await client.call('generation.complete', { generationId, outputs: [media] });
  await expect(clip).toHaveAttribute('data-clip-state', 'ready');
  await expect(clip).toHaveAccessibleName(/4 seconds/);
  expect(await client.call('timeline.read')).toMatchObject({
    clips: [{ id: clipId, start: 0, mediaKind: 'audio', src: { hash: media.hash } }], pending: [],
  });
  await track.screenshot({ path: info.outputPath('editor-voice-clip.png') });
});

test('a ready audio clip moves live and commits one placement on drop', async ({ page, tauriHost }) => {
  const client = await openEditor(page, tauriHost);
  const { clip, clipId, media } = await readyVoice(client);
  const box = (await clip.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 95, y, { steps: 5 });
  await expect.poll(async () => (await clip.boundingBox())!.x).toBeGreaterThan(box.x);
  expect(tauriHost.getInvocations('studio_timeline_edit')).toHaveLength(0);
  const preview = (await clip.boundingBox())!.x;
  await page.mouse.up();
  await expect.poll(() => tauriHost.getInvocations('studio_timeline_edit').length).toBe(1);
  await expect.poll(async () => (await clip.boundingBox())!.x).toBeCloseTo(preview, 0);
  await expect.poll(async () => {
    const moved = await client.call('timeline.read');
    expect(moved).toMatchObject({ clips: [{ id: clipId, src: { hash: media.hash } }] });
    return (moved.clips as { start: number }[])[0]!.start;
  }).toBeGreaterThan(0);
});

test('the audio inspector persists clip volume and fades', async ({ page, tauriHost }) => {
  const client = await openEditor(page, tauriHost);
  const { clip, clipId } = await readyVoice(client);
  await clip.click();
  const inspector = client.editor.getByRole('complementary', { name: 'Timeline inspector' });
  const volume = inspector.getByRole('spinbutton', { name: 'Clip volume percent' });
  const fade = inspector.getByRole('spinbutton', { name: 'Fade out frames' });
  await volume.fill('50');
  await volume.press('Tab');
  await expect.poll(() => client.call('timeline.read')).toMatchObject({ clips: [{ id: clipId, gain: 0.5 }] });
  await fade.fill('12');
  await fade.press('Tab');
  await expect.poll(() => client.call('timeline.read')).toMatchObject({ clips: [{ id: clipId, gain: 0.5, fadeOutF: 12 }] });
});

test('cuts audio where the waveform is clicked and closes the removed section', async ({ page, tauriHost }, info) => {
  const client = await openEditor(page, tauriHost);
  const { clip, clipId, media } = await readyVoice(client);
  const menu = page.getByRole('menu', { name: 'Clip actions', exact: true });
  const original = (await clip.boundingBox())!;
  const track = client.editor.getByRole('row', { name: 'Voice 1', exact: true });
  const audio = track.locator('[data-clip-id]');
  const openAt = async (seconds: number) => {
    await page.mouse.click(original.x + original.width * seconds / 4, original.y + original.height / 2, { button: 'right' });
    await expect(menu.getByText(`Cut point ${seconds.toFixed(3)}s`, { exact: true })).toBeVisible();
  };

  // Ripple trim removes the first three seconds of the source without leaving a gap.
  const ripple = client.editor.getByRole('button', { name: 'Ripple', exact: true });
  await ripple.click();
  await openAt(3);
  await menu.screenshot({ path: info.outputPath('audio-cut-menu.png') });
  await menu.getByRole('menuitem', { name: 'Trim start here', exact: true }).click();
  await expect.poll(() => client.call('timeline.read')).toMatchObject({
    clips: [{ id: clipId, start: 0, dur: 30, inMs: 3000, src: { hash: media.hash } }],
  });
  await client.editor.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(clip).toHaveAccessibleName(/4 seconds/);

  // Cut both edges of an interior section, then remove it from the same track.
  for (const seconds of [1, 3]) {
    await openAt(seconds);
    await menu.getByRole('menuitem', { name: 'Split here', exact: true }).click();
    await expect(audio).toHaveCount(seconds === 1 ? 2 : 3);
  }
  await audio.nth(1).click();
  await audio.nth(1).press('Shift+Backspace');
  await expect.poll(() => client.call('timeline.read')).toMatchObject({ clips: [
    { id: clipId, start: 0, dur: 30, inMs: 0, src: { hash: media.hash } },
    { start: 30, dur: 30, inMs: 3000, src: { hash: media.hash } },
  ] });
});

test('range tool drags over the waveform, isolates or deletes the range, and undoes in one step', async ({ page, tauriHost }, info) => {
  const client = await openEditor(page, tauriHost);
  const { clip, clipId, media } = await readyVoice(client);
  const tools = client.editor.getByRole('toolbar', { name: 'Edit tools', exact: true });
  const toggle = tools.getByRole('button', { name: 'Range tool', exact: true });
  const split = tools.getByRole('button', { name: 'Split range', exact: true });
  const deleteRange = tools.getByRole('button', { name: 'Delete range', exact: true });
  const undo = client.editor.getByRole('button', { name: 'Undo', exact: true });
  const highlight = clip.getByTestId('clip-range-highlight');
  const read = () => client.call('timeline.read');

  await clip.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Select range', exact: true }).click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await expect(deleteRange).toBeDisabled();
  await clip.press('Shift+F10');
  await expect(page.getByRole('menuitem', { name: 'Delete range', exact: true })).toBeDisabled();
  await expect(page.getByRole('menuitem', { name: 'Delete', exact: true })).toHaveCount(0);
  await expect(page.getByRole('menuitem', { name: 'Exit range tool', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  const drag = async () => {
    const box = (await clip.boundingBox())!;
    const y = box.y + box.height / 2;
    await page.mouse.move(box.x + box.width * 0.75, y);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.25, y, { steps: 5 });
    await expect(highlight).toHaveAttribute('data-range-start', '30');
    await expect(highlight).toHaveAttribute('data-range-end', '90');
    await expect(deleteRange).toBeDisabled();
  };
  await drag();
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(highlight).toHaveCount(0);
  expect(tauriHost.getInvocations('studio_timeline_edit')).toHaveLength(0);

  await drag();
  await page.mouse.up();
  await expect(tools.getByText('Start 1.000s End 3.000s')).toBeVisible();
  await tools.screenshot({ path: info.outputPath('range-tools.png') });
  await clip.screenshot({ path: info.outputPath('marked-range.png') });
  await expect(split).toBeEnabled();
  await clip.click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: 'Delete range', exact: true })).toBeEnabled();
  await page.getByRole('menu', { name: 'Clip actions' }).screenshot({ path: info.outputPath('range-context-menu.png') });
  await page.getByRole('menuitem', { name: 'Split range', exact: true }).click();
  await expect.poll(read).toMatchObject({ clips: [
    { id: clipId, start: 0, dur: 30, inMs: 0 },
    { start: 30, dur: 60, inMs: 1000 },
    { start: 90, dur: 30, inMs: 3000 },
  ] });
  await undo.click();
  await expect(clip).toHaveAccessibleName(/4 seconds/);

  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await drag();
  await page.mouse.up();
  await clip.press('Shift+Backspace');
  expect(tauriHost.getInvocations('studio_timeline_edit')).toHaveLength(2);
  await expect.poll(read).toMatchObject({ clips: [
    { id: clipId, start: 0, dur: 30, inMs: 0, src: { hash: media.hash } },
    { start: 30, dur: 30, inMs: 3000, src: { hash: media.hash } },
  ] });
  await expect(clip).toHaveAttribute('aria-pressed', 'false');
  await undo.click();
  await expect.poll(read).toMatchObject({ clips: [{ id: clipId, start: 0, dur: 120, inMs: 0 }] });

  await clip.press('Enter');
  await clip.press('Home');
  for (let i = 0; i < 3; i++) await clip.press('Shift+ArrowRight');
  await clip.press('i');
  for (let i = 0; i < 6; i++) await clip.press('Shift+ArrowRight');
  await clip.press('o');
  await expect(highlight).toHaveAttribute('data-range-start', '30');
  await expect(highlight).toHaveAttribute('data-range-end', '90');
});

test('retry rearms a failed audio clip without adding a second clip', async ({ page, tauriHost }) => {
  const client = await openEditor(page, tauriHost);
  const clipId = await beginVoice(client);
  await client.call('generation.fail', { generationId, code: 'provider_unavailable', message: 'Audio provider unavailable.' });
  const clip = client.editor.locator(`[data-clip-id="${clipId}"]`);
  await expect(clip).toHaveAttribute('data-clip-state', 'failed');
  tauriHost.overrideCommand('studio_generate_audio', async (args) => {
    expect(args).toMatchObject({ project_id: client.project.projectId, retry_of: generationId });
    const retryId = 'gen_voice_retry';
    const result = await client.call('generation.begin', {
      generationId: retryId, retryOf: generationId, clientId: client.clientId, actor: client.actor,
    });
    return { generationId: retryId, placeholders: result.placeholders, clip: result.clip };
  });
  await clip.click({ button: 'right' });
  await page.getByRole('menu', { name: 'Clip actions', exact: true })
    .getByRole('menuitem', { name: 'Try again', exact: true }).click();
  await expect(clip).toHaveAttribute('data-clip-state', 'pending');
  expect(await client.call('timeline.read')).toMatchObject({ clips: [{ id: clipId, pending: 'gen_voice_retry' }] });
});
