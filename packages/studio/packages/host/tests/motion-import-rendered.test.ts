import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readProject, readTimeline } from '@exec-studio/project';
import { expect, it } from 'vitest';
import { HostRuntime } from '../src';

it('prepares a native-staged MP4 as the sole clip in a saved timeline', async () => {
  const stage = await realpath(await mkdtemp(join(tmpdir(), 'exec-rendered-motion-')));
  try {
    const projectDir = join(stage, 'project');
    const bytes = Buffer.from('native-admitted blob');
    const hash = createHash('sha1').update(bytes).digest('hex');
    const prefix = join(projectDir, 'media', hash.slice(0, 2));
    const path = join(prefix, `${hash}.mp4`);
    await mkdir(prefix, { recursive: true });
    await writeFile(path, bytes);
    const host = new HostRuntime({ emit: () => {} });
    const result = await host.dispatch('editor.prepareRenderedMotionImport', {
      stageDirectory: stage,
      title: 'Product preview',
      media: {
        hash, kind: 'video', ext: 'mp4', mime: 'video/mp4', source: 'imported',
        bytes: bytes.length, width: 1280, height: 720, fps: 30, durationMs: 2000, hasAudio: true,
      },
    });
    await host.shutdown();
    expect(result).toMatchObject({ kind: 'project', title: 'Product preview' });
    const saved = await readProject(projectDir);
    try {
      const timeline = readTimeline(saved.project.doc);
      expect(timeline.clips).toMatchObject([{
        type: 'media', mediaKind: 'video', start: 0, dur: 60, src: { hash, ext: 'mp4', hasAudio: true },
      }]);
      expect(await readFile(path)).toEqual(bytes);
    } finally {
      saved.project.doc.destroy();
    }
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
});
