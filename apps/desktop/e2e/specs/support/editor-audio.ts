import type { Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect } from '../../fixtures/test.js';
import type { PlaywrightTauriHost } from '../../host/tauri-host.js';
import { openMainWorktree } from '../studio-helpers.js';

/** Editor and generated-audio fixtures shared by the Editor timeline specs. */
export function studioClient(host: PlaywrightTauriHost) {
  const project = [...host.studio.projectsById.values()][0]!;
  const clientId = String(host.getInvocations('studio_project_open').at(-1)!.args.client_id);
  const actor = `person:${host.state.fapi.userId}`;
  const call = (op: string, args: Record<string, unknown> = {}) =>
    host.studio.call(op, { projectId: project.projectId, ...args });
  return { call, project, clientId, actor };
}

export async function openEditor(page: Page, host: PlaywrightTauriHost) {
  await openMainWorktree(page);
  await page.getByRole('button', { name: 'New workspace tab' }).first().click();
  await page.getByRole('menuitem', { name: 'New editor', exact: true }).click();
  const editor = page.getByTestId('editor-view');
  await expect(editor.getByTestId('timeline-dock')).toBeVisible();
  return { editor, ...studioClient(host) };
}

export async function registerAudio(client: ReturnType<typeof studioClient>) {
  // These tests exercise timeline metadata. Audio decoding has its own browser fixture.
  const bytes = Buffer.alloc(4096, 1);
  const hash = createHash('sha1').update(bytes).digest('hex');
  const ext = 'mp3';
  const durationMs = 4_000;
  const dir = join(client.project.projectDir, 'media', hash.slice(0, 2));
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, `${hash}.${ext}`), bytes);
  await client.call('media.register', {
    kind: 'audio', hash, ext, durationMs, mime: 'audio/mpeg', bytes: bytes.length, source: 'imported',
  });
  return { kind: 'audio', hash, ext, durationMs };
}

export const voice = { kind: 'voice', text: 'Meet Pulse. Your day in one calm glance.' };
export const generationId = 'gen_voice_test';

export async function beginVoice({ call, clientId, actor }: ReturnType<typeof studioClient>) {
  const result = await call('generation.begin', {
    generationId, clientId, actor, request: { ...voice, place: { start: 0 } },
  });
  expect(result).toMatchObject({ clip: expect.any(String), placeholders: [] });
  return String(result.clip);
}

export async function readyVoice(client: ReturnType<typeof openEditor> extends Promise<infer T> ? T : never) {
  const clipId = await beginVoice(client);
  const media = await registerAudio(client);
  await client.call('generation.complete', { generationId, outputs: [media] });
  const clip = client.editor.locator(`[data-clip-id="${clipId}"]`);
  await expect(clip).toHaveAttribute('data-clip-state', 'ready');
  return { clip, clipId, media };
}
