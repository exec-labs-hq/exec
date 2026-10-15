import { mkdir, readdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { createProjectDoc } from '@exec-studio/sync';
import * as Y from 'yjs';
import { GENERATIONS_DIR, PENDING_FILE, readGenerations, readProject, writeGenerations, writeProject } from '../src';
import { fixture } from './fixture';

const done = { id: 'gen_1', at: '2026-10-10T00:00:00Z', actor: 'agent:run_1', kind: 'image',
  model: 'openrouter:test', prompt: 'A blue square', state: 'done', outputs: ['a'.repeat(40)] };
const running = { id: 'gen_2', prompt: 'Still drawing', state: 'running', outputs: [] };
const set = (project: ReturnType<typeof createProjectDoc>, record: Record<string, unknown>) =>
  project.generations.set(String(record.id), new Y.Map(Object.entries(record)));

async function setup() {
  const f = await fixture();
  return { ...f, wiring: join(f.dir, 'wiring') };
}

test('finished records get one shared file each and open ones stay local', async () => {
  const f = await setup();
  try {
    set(f.project, done);
    set(f.project, running);
    await writeProject(f.dir, f.project);
    await writeGenerations(f.wiring, f.project);
    expect(await readdir(join(f.wiring, GENERATIONS_DIR))).toEqual(['gen_1.json']);
    expect(JSON.parse(await readFile(join(f.wiring, GENERATIONS_DIR, 'gen_1.json'), 'utf8')))
      .toEqual({ canvas: f.project.meta.get('id'), generation: done });
    expect(await readFile(join(f.wiring, PENDING_FILE), 'utf8')).toContain('"id":"gen_2"');
    expect(await readdir(f.dir)).not.toContain(GENERATIONS_DIR);
    const loaded = await readProject(f.dir);
    try {
      await readGenerations(f.wiring, loaded.project);
      expect(loaded.project.generations.toJSON()).toEqual({ gen_1: done, gen_2: running });
    } finally { loaded.project.doc.destroy(); }
  } finally { await f.cleanup(); }
});

test('a shared record is never rewritten and wins over a stale pending copy', async () => {
  const f = await setup();
  try {
    set(f.project, { ...done, state: 'running' });
    await writeGenerations(f.wiring, f.project);
    set(f.project, done);
    await writeGenerations(f.wiring, f.project);
    const shared = await readFile(join(f.wiring, GENERATIONS_DIR, 'gen_1.json'), 'utf8');
    await expect(readdir(join(f.wiring, 'local'))).resolves.toEqual([]);
    // A crash between the two writes leaves the old pending copy behind.
    await writeFile(join(f.wiring, PENDING_FILE),
      `{"id":"${f.project.meta.get('id')}","t":"canvas"}\n${JSON.stringify({ ...done, state: 'running' })}\n`);
    set(f.project, { ...done, prompt: 'Edited later' });
    await writeGenerations(f.wiring, f.project);
    expect(await readFile(join(f.wiring, GENERATIONS_DIR, 'gen_1.json'), 'utf8')).toBe(shared);
    const other = createProjectDoc({ id: String(f.project.meta.get('id')), title: 'Reader' });
    try {
      await readGenerations(f.wiring, other);
      expect(other.generations.get('gen_1')?.get('state')).toBe('done');
    } finally { other.doc.destroy(); }
  } finally { await f.cleanup(); }
});

test('records for another canvas or unreadable files are skipped one at a time', async () => {
  const f = await setup();
  const old = createProjectDoc({ id: 'cp_22222222-2222-4222-8222-222222222222', title: 'Old canvas' });
  try {
    set(old, { ...done, id: 'gen_old' });
    await writeGenerations(f.wiring, old);
    set(f.project, done);
    await writeGenerations(f.wiring, f.project);
    await writeFile(join(f.wiring, GENERATIONS_DIR, 'gen_bad.json'), '{oops');
    await writeFile(join(f.wiring, GENERATIONS_DIR, 'gen_bytes.json'), Buffer.from([0xff]));
    const reader = createProjectDoc({ id: String(f.project.meta.get('id')), title: 'Reader' });
    try {
      await readGenerations(f.wiring, reader);
      expect([...reader.generations.keys()]).toEqual(['gen_1']);
    } finally { reader.doc.destroy(); }
  } finally { old.doc.destroy(); await f.cleanup(); }
});

test('a missing wiring folder reads as no records', async () => {
  const f = await setup();
  try {
    await readGenerations(join(f.dir, 'missing'), f.project);
    expect(f.project.generations.size).toBe(0);
  } finally { await f.cleanup(); }
});

test('saving a record refuses a symbolic link in its place', async () => {
  const f = await setup();
  try {
    const outside = join(f.dir, 'outside');
    await writeFile(outside, 'untouched');
    await mkdir(join(f.wiring, GENERATIONS_DIR), { recursive: true });
    await symlink(outside, join(f.wiring, GENERATIONS_DIR, 'gen_1.json'));
    set(f.project, done);
    await expect(writeGenerations(f.wiring, f.project)).rejects.toThrow('ordinary files');
    expect(await readFile(outside, 'utf8')).toBe('untouched');
  } finally { await f.cleanup(); }
});
