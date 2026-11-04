import { readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { loadSession } from '../src/session';
import { hostFixture } from './fixtures';

async function snapshot(folder: string): Promise<Record<string, { bytes: string; mtime: number }>> {
  const result: Record<string, { bytes: string; mtime: number }> = {};
  for (const name of await readdir(folder, { recursive: true })) {
    const path = join(folder, name);
    const metadata = await stat(path);
    if (metadata.isFile()) result[name] = { bytes: (await readFile(path)).toString('base64'), mtime: metadata.mtimeMs };
  }
  return result;
}

test('read-only open, system repairs, preview and close leave every archived byte and mtime unchanged', async () => {
  const f = await hostFixture();
  await f.session.dispose(true);
  f.runtime.projects.sessions.delete(f.projectId);
  const before = await snapshot(f.projectDir);
  const session = await loadSession(f.projectDir, f.wiringDir, f.blobDir, () => undefined, true);
  try {
    // Load-time layout/generation repairs emit document updates through this same listener.
    session.project.meta.set('title', 'System repair must remain in memory');
    session.preview.schedule();
    await new Promise((resolve) => setTimeout(resolve, 3300));
    expect(await snapshot(f.projectDir)).toEqual(before);
    await expect(session.save(true)).rejects.toMatchObject({ code: 'read_only' });
  } finally {
    await session.dispose();
  }
  expect(await snapshot(f.projectDir)).toEqual(before);
});

test('native read-only admission reaches the Host gate, then an idle restored canvas opens writable', async () => {
  const f = await hostFixture();
  await f.session.dispose(true);
  f.runtime.projects.sessions.delete(f.projectId);
  const args = { projectDir: f.projectDir, wiringDir: f.wiringDir, blobDir: f.blobDir, clientId: 'reader', actor: 'person:test' };
  await f.runtime.dispatch('project.open', { ...args, readOnly: true });
  const read = f.runtime.projects.get(f.projectId);
  expect(read.readOnly).toBe(true);
  await expect(f.call('files.resolve', { choice: 'keep_mine' })).rejects.toMatchObject({ code: 'read_only' });
  await expect(f.call('sync.stateVector')).resolves.toHaveProperty('stateVector');
  await f.call('project.close', { clientId: 'reader' });
  await f.runtime.dispatch('project.open', { ...args, readOnly: false });
  expect(f.runtime.projects.get(f.projectId).readOnly).toBe(false);
  expect(f.runtime.projects.get(f.projectId)).not.toBe(read);
});
