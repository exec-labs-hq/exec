import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, expect, test, vi } from 'vitest';
import { registerStudioCommandHandlers } from '../host/studio-commands-handlers.js';
import { StudioHostAdapter } from '../host/studio-host-adapter.js';
import type { CommandHandler, PlaywrightTauriHost } from '../host/tauri-host.js';

const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))); });
async function fixture() {
  const rootDir = await mkdtemp(join(tmpdir(), 'studio-draft-test-'));
  dirs.push(rootDir);
  const projectDir = join(rootDir, 'drafts', 'draft');
  await mkdir(projectDir, { recursive: true });
  await writeFile(join(projectDir, 'canvas.json'), JSON.stringify({ id: 'cp_test', title: 'Edited title' }));
  const studio = new StudioHostAdapter(async () => undefined);
  vi.spyOn(studio, 'ensureRoot').mockResolvedValue({ rootDir, blobDir: join(rootDir, 'blobs') });
  const call = vi.spyOn(studio, 'call').mockImplementation(async (op, args) => {
    if (op === 'project.unload' && args.discard && args.projectDir !== projectDir) throw new Error('invalid_arguments');
    return {};
  });
  const record = { projectId: 'cp_test', slug: 'draft', title: 'Edited title', draft: true, threadId: 'thread', projectDir, wiringDir: join(rootDir, 'wiring') };
  studio.projectsById.set(record.projectId, record);
  studio.projectsBySlug.set('draft:draft', record);
  const handlers = new Map<string, CommandHandler>();
  registerStudioCommandHandlers({ studio, state: { fapi: { userId: 'owner' } }, registerHandler: (name: string, handler: CommandHandler) => handlers.set(name, handler) } as unknown as PlaywrightTauriHost);
  return { studio, call, record, rootDir, projectDir, invoke: (name: string, args: Record<string, unknown>) => Promise.resolve(handlers.get(name)!(args, 'console')) };
}

test('publish flushes and moves the same document before registering saved location', async () => {
  const f = await fixture();
  await f.invoke('studio_project_publish_draft', { project_id: 'cp_test', slug: 'draft', thread_id: 'thread' });
  expect(f.call).toHaveBeenCalledWith('project.unload', expect.objectContaining({ projectId: 'cp_test', discard: false }));
  await expect(stat(f.projectDir)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(f.record.projectDir).toBe(join(f.rootDir, 'canvases', 'edited-title'));
  expect(JSON.parse(await readFile(join(f.record.projectDir, 'canvas.json'), 'utf8'))).toMatchObject({ id: 'cp_test', title: 'Edited title' });
});

test('discard unloads the exact owned draft and removes its files', async () => {
  const f = await fixture();
  await f.invoke('studio_project_discard_draft', { project_id: 'cp_test', slug: 'draft', thread_id: 'thread' });
  expect(f.call).toHaveBeenCalledWith('project.unload', { projectId: 'cp_test', discard: true, projectDir: f.projectDir });
  await expect(stat(f.projectDir)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(f.studio.projectsById.has('cp_test')).toBe(false);
});

test('failed discard retains the registry and files', async () => {
  const f = await fixture();
  f.call.mockRejectedValueOnce(new Error('busy'));
  await expect(f.invoke('studio_project_discard_draft', { project_id: 'cp_test', slug: 'draft', thread_id: 'thread' })).rejects.toThrow('busy');
  expect(f.studio.projectsById.has('cp_test')).toBe(true);
  expect((await stat(f.projectDir)).isDirectory()).toBe(true);
});

test.each([undefined, null, [], { actor: 'agent:codex', label: 'Edit' }, { actor: 'person:ui', label: '' }, { actor: 'person:ui', label: 'x'.repeat(257) }, { actor: 'person:ui', label: 'Edit', clientId: 'other' }, { actor: 'person:ui', label: 'Edit', extra: true }])('rejects invalid person origin %# before forwarding', async (origin) => {
  const f = await fixture();
  await expect(f.invoke('studio_sync_push', { project_id: 'cp_test', client_id: 'client', update: 'AAA=', origin })).rejects.toThrow();
  expect(f.call).not.toHaveBeenCalled();
});

test('normalizes the authenticated actor after validating native scalar limits', async () => {
  const f = await fixture();
  const label = '🙂'.repeat(256);
  await f.invoke('studio_sync_push', { project_id: 'cp_test', client_id: 'client', update: 'AAA=', origin: { actor: 'person:ui', label, clientId: 'client' } });
  expect(f.call).toHaveBeenCalledWith('sync.push', expect.objectContaining({ origin: { actor: 'person:owner', label } }));
});
