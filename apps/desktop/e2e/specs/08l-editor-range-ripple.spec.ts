import { expect, test } from '../fixtures/test.js';
import { openEditor, readyVoice } from './support/editor-audio.js';

test.setTimeout(90_000);

test('toolbar Delete range leaves a later clip in place unless Ripple is on, and Undo restores it in one step', async ({ page, tauriHost }) => {
  const client = await openEditor(page, tauriHost);
  const { clip, clipId } = await readyVoice(client);
  await client.call('timeline.edit', { clientId: client.clientId, actor: client.actor, ops: [{ op: 'duplicate', id: clipId, start: 150 }] });
  const tools = client.editor.getByRole('toolbar', { name: 'Edit tools', exact: true });
  const deleteRange = tools.getByRole('button', { name: 'Delete range', exact: true });
  const undo = client.editor.getByRole('button', { name: 'Undo', exact: true });
  const read = () => client.call('timeline.read') as Promise<{ clips: { id: string; start: number; dur: number }[] }>;
  const laterStart = async () => Math.max(...(await read()).clips.map((c) => c.start));
  const select = async () => {
    await clip.click();
    const rangeTool = tools.getByRole('button', { name: 'Range tool', exact: true });
    if (await rangeTool.getAttribute('aria-pressed') !== 'true') await rangeTool.click();
    const box = (await clip.boundingBox())!;
    const y = box.y + box.height / 2;
    await page.mouse.move(box.x + box.width * 0.75, y);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.25, y, { steps: 5 });
    await page.mouse.up();
    await expect(deleteRange).toBeEnabled();
  };
  expect(await laterStart()).toBe(150);

  await select();
  await deleteRange.click();
  await expect.poll(async () => (await read()).clips.length).toBe(3);
  expect(await laterStart()).toBe(150);
  await undo.click();
  await expect.poll(async () => (await read()).clips.length).toBe(2);
  expect(await laterStart()).toBe(150);

  await client.editor.getByRole('button', { name: 'Ripple', exact: true }).click();
  await select();
  await deleteRange.click();
  await expect.poll(laterStart).toBe(90);
  await undo.click();
  await expect.poll(laterStart).toBe(150);
  expect((await read()).clips).toHaveLength(2);
});
