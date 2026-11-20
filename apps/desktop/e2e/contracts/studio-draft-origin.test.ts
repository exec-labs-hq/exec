import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, onTestFinished, test, vi } from 'vitest';
import { PlaywrightTauriHost } from '../host/tauri-host.js';

async function fixture() {
  const rootDir = await mkdtemp(join(tmpdir(), 'studio-draft-test-'));
  onTestFinished(() => rm(rootDir, { recursive: true, force: true }));
  const projectDir = join(rootDir, 'drafts', 'draft');
  await mkdir(projectDir, { recursive: true });
  await writeFile(join(projectDir, 'canvas.json'), JSON.stringify({ id: 'cp_test', title: 'Edited title' }));
  const host = new PlaywrightTauriHost();
  onTestFinished(() => host.dispose());
  const { studio } = host;
  vi.spyOn(studio, 'ensureRoot').mockResolvedValue({ rootDir, blobDir: join(rootDir, 'blobs') });
  const call = vi.spyOn(studio, 'call').mockImplementation(async (op, args) => {
    if (op === 'project.unload' && args.discard && args.projectDir !== projectDir) throw new Error('invalid_arguments');
    if (op === 'sync.push') {
      return { history: { revision: 1, canUndo: true, canRedo: false, undoLabel: 'Edit', redoLabel: null } };
    }
    return {};
  });
  const record = { projectId: 'cp_test', slug: 'draft', title: 'Edited title', draft: true, threadId: 'thread', projectDir, wiringDir: join(rootDir, 'wiring') };
  studio.projectsById.set(record.projectId, record);
  studio.projectsBySlug.set('draft:draft', record);
  return { host, studio, call, record, rootDir, projectDir, invoke: (name: string, args: Record<string, unknown>) => host.invoke('console', name, args) };
}

test('publish flushes and moves the same document before registering saved location', async () => {
  const f = await fixture();
  const emit = vi.spyOn(f.host, 'emit');
  await expect(f.invoke('studio_project_publish_draft', { project_id: 'cp_test', slug: 'draft', thread_id: 'thread' }))
    .resolves.toEqual({ slug: 'edited-title', dirLabel: 'canvases/edited-title' });
  expect(f.call).toHaveBeenCalledWith('project.unload', expect.objectContaining({ projectId: 'cp_test', discard: false }));
  await expect(stat(f.projectDir)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(f.record.projectDir).toBe(join(f.rootDir, 'canvases', 'edited-title'));
  expect(f.studio.projectsBySlug.has('draft:draft')).toBe(false);
  expect(f.studio.projectsBySlug.get('saved:edited-title')).toBe(f.record);
  expect(JSON.parse(await readFile(join(f.record.projectDir, 'canvas.json'), 'utf8'))).toMatchObject({ id: 'cp_test', title: 'Edited title' });
  expect(emit).toHaveBeenCalledExactlyOnceWith('studio://catalog-changed', { threadId: 'thread' });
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
  expect(f.call).toHaveBeenCalledWith('sync.push', expect.objectContaining({ origin: { actor: `person:${f.host.state.fapi.userId}`, label } }));
});
