import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';
import * as Y from 'yjs';
import { createProjectGraph } from '@exec-studio/sync';
import { mediaRelativePath, readProject, writeProject } from '../src';
import { fixture } from './fixture';

const run = promisify(execFile);
const git = (cwd: string, ...args: string[]) =>
  run('git', ['-c', 'user.name=Studio Test', '-c', 'user.email=studio@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd });

// A real 1x1 PNG, so the image is ordinary binary content that git must carry byte for byte.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

async function files(root: string, dir = root): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await files(root, full)));
    else out.push(relative(root, full));
  }
  return out.sort();
}

test('a canvas with an image survives commit, clone and open byte for byte', async () => {
  const f = await fixture(3);
  const hash = createHash('sha1').update(PNG).digest('hex');
  try {
    const repo = join(f.dir, 'origin');
    const canvasDir = join(repo, 'canvases', 'onboarding');
    await mkdir(join(canvasDir, 'media', hash.slice(0, 2)), { recursive: true });
    await writeFile(join(canvasDir, mediaRelativePath(hash, 'png')), PNG);
    f.project.media.set(hash, new Y.Map(Object.entries({ hash, ext: 'png', mime: 'image/png',
      bytes: PNG.length, width: 1, height: 1, source: 'imported' })));
    f.project.nodes.get('12:1')!.set('fills', [{ type: 'IMAGE', imageHash: hash, opacity: 1, visible: true, imageScaleMode: 'FILL' }]);
    await writeProject(canvasDir, f.project);

    await git(repo, 'init', '--quiet');
    await git(repo, 'add', '-A');
    await git(repo, 'commit', '--quiet', '-m', 'Add onboarding canvas');
    const clone = join(f.dir, 'clone');
    await run('git', ['clone', '--quiet', repo, clone]);

    const cloned = join(clone, 'canvases', 'onboarding');
    const names = await files(canvasDir);
    expect(await files(cloned)).toEqual(names);
    expect(names).toContain(mediaRelativePath(hash, 'png'));
    for (const name of names) {
      expect(await readFile(join(cloned, name)), name).toEqual(await readFile(join(canvasDir, name)));
    }

    const opened = await readProject(cloned);
    try {
      expect(opened.project.media.toJSON()).toEqual(f.project.media.toJSON());
      expect(createProjectGraph(opened.project).getNode('12:1')!.fills[0]).toMatchObject({ type: 'IMAGE', imageHash: hash });
      expect(createProjectGraph(opened.project).getNode('12:3')!.name).toBe('Card 3');
      // Opening and saving the clone must not dirty it: the canonical bytes are already what a save produces.
      expect((await writeProject(cloned, opened.project)).changedPaths).toEqual([]);
      expect((await git(clone, 'status', '--porcelain')).stdout).toBe('');
    } finally { opened.project.doc.destroy(); }
  } finally { await f.cleanup(); }
});
