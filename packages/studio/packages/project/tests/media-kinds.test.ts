import { expect, test } from 'vitest';
import { createProjectGraph } from '@exec-studio/sync';
import * as Y from 'yjs';
import {
  mediaKindForExt,
  mediaRelativePath,
  readProject,
  writeProject,
} from '../src';
import { parseManifest } from '../src/schema';
import { fixture } from './fixture';

const HASH_A = 'a'.repeat(40);
const HASH_B = 'b'.repeat(40);
const HASH_C = 'c'.repeat(40);
const HASH_D = 'd'.repeat(40);

test('mediaRelativePath and mediaKindForExt support image, video, and audio extensions only', () => {
  expect(mediaKindForExt('png')).toBe('image');
  expect(mediaKindForExt('mp4')).toBe('video');
  expect(mediaKindForExt('mov')).toBe('video');
  expect(mediaKindForExt('m4v')).toBe('video');
  expect(mediaKindForExt('m4a')).toBe('audio');
  expect(mediaKindForExt('mp3')).toBe('audio');
  expect(mediaKindForExt('wav')).toBe('audio');
  expect(mediaKindForExt('aac')).toBe('audio');
  expect(mediaKindForExt('aiff')).toBe('audio');
  expect(mediaKindForExt('webm')).toBeUndefined();

  expect(mediaRelativePath(HASH_A, 'mp4')).toBe(`media/aa/${HASH_A}.mp4`);
  expect(mediaRelativePath(HASH_B, 'mp3')).toBe(`media/bb/${HASH_B}.mp3`);
  expect(() => mediaRelativePath(HASH_A, 'webm')).toThrow();
  expect(() => mediaRelativePath(HASH_A, 'mkv')).toThrow();
  expect(() => mediaRelativePath(HASH_A, 'avi')).toThrow();
});

test('old image-only manifests without kind load unchanged and save byte-identically', async () => {
  const f = await fixture();
  try {
    f.project.media.set(
      HASH_A,
      new Y.Map(
        Object.entries({
          hash: HASH_A,
          ext: 'png',
          mime: 'image/png',
          bytes: 1024,
          width: 320,
          height: 240,
          source: 'imported',
        }),
      ),
    );
    await writeProject(f.dir, f.project);
    const loaded = await readProject(f.dir);
    try {
      expect(loaded.project.media.toJSON()).toEqual(f.project.media.toJSON());
      expect((await writeProject(f.dir, loaded.project)).changedPaths).toEqual([]);
    } finally {
      loaded.project.doc.destroy();
    }
  } finally {
    await f.cleanup();
  }
});

test('video, audio, and derived media records plus node.media round-trip cleanly', async () => {
  const f = await fixture();
  try {
    f.project.media.set(
      HASH_A,
      new Y.Map(
        Object.entries({
          kind: 'video',
          hash: HASH_A,
          ext: 'mp4',
          mime: 'video/mp4',
          bytes: 4 * 1024 * 1024 * 1024,
          width: 1920,
          height: 1080,
          source: 'imported',
          durationMs: 12_500,
          fps: 30,
          hasAudio: true,
          codec: 'avc1',
          rotation: 90,
          vfr: false,
          bitrateKbps: 8_200,
        }),
      ),
    );
    f.project.media.set(
      HASH_B,
      new Y.Map(
        Object.entries({
          kind: 'audio',
          hash: HASH_B,
          ext: 'mp3',
          mime: 'audio/mpeg',
          bytes: 256 * 1024 * 1024,
          width: 0,
          height: 0,
          source: 'generated',
          durationMs: 30_000,
          hasAudio: true,
          codec: 'mp3',
        }),
      ),
    );
    f.project.media.set(
      HASH_C,
      new Y.Map(
        Object.entries({
          kind: 'image',
          hash: HASH_C,
          ext: 'jpg',
          mime: 'image/jpeg',
          bytes: 24_000,
          width: 480,
          height: 270,
          source: 'derived',
        }),
      ),
    );
    f.project.nodes.get('12:1')!.set('media', {
      kind: 'video',
      hash: HASH_A,
      ext: 'mp4',
      durationMs: 12_500,
      fps: 30,
      hasAudio: true,
      width: 1920,
      height: 1080,
    });

    await writeProject(f.dir, f.project);
    const loaded = await readProject(f.dir);
    try {
      expect(loaded.project.media.toJSON()).toEqual(f.project.media.toJSON());
      expect(createProjectGraph(loaded.project).getNode('12:1')?.media).toEqual({
        kind: 'video',
        hash: HASH_A,
        ext: 'mp4',
        durationMs: 12_500,
        fps: 30,
        hasAudio: true,
        width: 1920,
        height: 1080,
      });
      expect((await writeProject(f.dir, loaded.project)).changedPaths).toEqual([]);
    } finally {
      loaded.project.doc.destroy();
    }
  } finally {
    await f.cleanup();
  }
});

test('parseManifest enforces per-kind byte caps and extension-kind matching', () => {
  const makeManifest = (media: Record<string, unknown>[]) =>
    JSON.stringify({
      schema: 1,
      id: 'cp_11111111-2222-3333-4444-555555555555',
      title: 'Video test',
      createdAt: '2026-11-19T00:00:00.000Z',
      engine: 'exec-studio@1',
      root: '0:0',
      pages: [{ id: '0:1', name: 'Page 1', file: 'pages/001-page-1.jsonl' }],
      variables: { collections: [], variables: [] },
      settings: {},
      media,
    });

  // Valid ceilings: 100 MiB image, 512 MiB audio (omitted width/height), 8 GiB video.
  expect(() =>
    parseManifest(
      makeManifest([
        {
          hash: HASH_A,
          ext: 'png',
          mime: 'image/png',
          bytes: 100 * 1024 * 1024,
          width: 100,
          height: 100,
          source: 'imported',
        },
        {
          kind: 'audio',
          hash: HASH_B,
          ext: 'wav',
          mime: 'audio/wav',
          bytes: 512 * 1024 * 1024,
          source: 'imported',
        },
        {
          kind: 'video',
          hash: HASH_C,
          ext: 'mov',
          mime: 'video/quicktime',
          bytes: 8 * 1024 * 1024 * 1024,
          width: 3840,
          height: 2160,
          source: 'imported',
        },
      ]),
    ),
  ).not.toThrow();

  // Reject over-cap image, audio, video, and mismatched ext/kind.
  expect(() =>
    parseManifest(
      makeManifest([
        {
          hash: HASH_A,
          ext: 'png',
          mime: 'image/png',
          bytes: 100 * 1024 * 1024 + 1,
          width: 100,
          height: 100,
          source: 'imported',
        },
      ]),
    ),
  ).toThrow();
  expect(() =>
    parseManifest(
      makeManifest([
        {
          kind: 'audio',
          hash: HASH_B,
          ext: 'mp3',
          mime: 'audio/mpeg',
          bytes: 512 * 1024 * 1024 + 1,
          source: 'imported',
        },
      ]),
    ),
  ).toThrow();
  expect(() =>
    parseManifest(
      makeManifest([
        {
          kind: 'video',
          hash: HASH_C,
          ext: 'mp4',
          mime: 'video/mp4',
          bytes: 8 * 1024 * 1024 * 1024 + 1,
          width: 1920,
          height: 1080,
          source: 'imported',
        },
      ]),
    ),
  ).toThrow();
  expect(() =>
    parseManifest(
      makeManifest([
        {
          kind: 'video',
          hash: HASH_D,
          ext: 'png',
          mime: 'image/png',
          bytes: 100,
          width: 100,
          height: 100,
          source: 'imported',
        },
      ]),
    ),
  ).toThrow();
});
