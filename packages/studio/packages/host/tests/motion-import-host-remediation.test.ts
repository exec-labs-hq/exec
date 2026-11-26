import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MotionClip } from 'exec-video/model';
import { convertHyperframesMotion, parseHyperframesEntry } from 'exec-video/motion';
import { afterEach, describe, expect, it } from 'vitest';
import { HostRuntime } from '../src';

const folders: string[] = [];
const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aXVQAAAAASUVORK5CYII=',
  'base64',
);

function makeValidWoff2(payloadSize = 64): Buffer {
  const total = Math.max(48, payloadSize);
  const buf = Buffer.alloc(total, 0x41);
  buf.write('wOF2', 0, 'ascii');
  buf.writeUInt32BE(total, 8);
  return buf;
}

function makePcmWav(durationSec: number, sampleRate = 8000): Buffer {
  const numSamples = Math.max(1, Math.round(durationSec * sampleRate));
  const dataBytes = numSamples * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataBytes, 40);
  return buf;
}

async function makeTempRoot() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'exec-motion-host-remed-')));
  folders.push(root);
  return root;
}

afterEach(async () => {
  await Promise.all(folders.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

describe('REV-003, REV-004, REV-008, REV-015, REV-016, REV-017, REV-020, REV-021: Host isolation, fonts, audio, and paths', () => {
  it('registers WOFF2 fonts as content-addressed project assets, supports URL-encoded space paths, and clamps omitted audio duration', async () => {
    const root = await makeTempRoot();
    const sourceDir = join(root, 'source');
    const stageDir = join(root, 'stage');
    await mkdir(join(sourceDir, 'assets'), { recursive: true });
    await mkdir(join(sourceDir, 'scenes'), { recursive: true });
    await mkdir(stageDir, { recursive: true });

    await writeFile(join(sourceDir, 'assets', 'my logo.png'), PIXEL);
    await writeFile(join(sourceDir, 'assets', 'my font.woff2'), makeValidWoff2(50 * 1024));
    await writeFile(join(sourceDir, 'assets', 'short tone.wav'), makePcmWav(1.5));

    const entryHtml = `<!doctype html><html data-composition-variables='${JSON.stringify([{ id: 'prompt', type: 'string', default: 'Hello' }])}'><head></head><body>
      <div data-composition-id="root" data-width="640" data-height="360" data-duration="2" data-fps="30">
        <div class="clip" data-composition-id="scene" data-composition-src="scenes/my%20scene.html" data-start="0" data-duration="2"></div>
        <audio src="assets/short%20tone.wav" data-start="0" data-volume="0.8"></audio>
      </div>
    </body></html>`;

    const sceneHtml = `<!doctype html><html><head><style>
      @font-face { font-family: "TestFont"; src: url("assets/my%20font.woff2") format("woff2"); }
      #stage { font-family: "TestFont", sans-serif; }
    </style></head><body>
      <div id="stage" data-composition-id="scene" data-width="640" data-height="360" data-duration="2" data-fps="30">
        <h1 id="t" data-var-text="prompt">Hello</h1>
        <img src="assets/my%20logo.png" alt="Logo">
      </div>
      <script>
        const tl = gsap.timeline({ paused: true });
        tl.to('#t', { opacity: 1, duration: 1 }, 0);
        window.__timelines["scene"] = tl;
      </script>
    </body></html>`;

    await writeFile(join(sourceDir, 'index.html'), entryHtml);
    await writeFile(join(sourceDir, 'scenes', 'my scene.html'), sceneHtml);

    const runtime = new HostRuntime({ emit: () => undefined });
    try {
      const res = await runtime.dispatch('editor.prepareMotionImport', {
        sourceDirectory: sourceDir,
        stageDirectory: stageDir,
      }) as { kind: string; projectId: string; title: string };
      expect(res.kind).toBe('project');

      const wiringDir = await mkdtemp(join(root, 'wiring-'));
      const blobDir = await mkdtemp(join(root, 'blobs-'));
      const projectDir = join(stageDir, 'project');
      await runtime.dispatch('project.open', {
        projectDir, wiringDir, blobDir, clientId: 'c1', actor: 'person:test',
      });
      const tl = await runtime.dispatch('timeline.read', { projectId: res.projectId }) as { clips: Array<Record<string, unknown>> };
      const audioClip = tl.clips.find((c) => c.type === 'media' && c.mediaKind === 'audio') as { dur?: number } | undefined;
      const motionClip = tl.clips.find((c) => c.type === 'motion') as unknown as MotionClip;
      expect(audioClip?.dur).toBe(45);
      const fontAssets = Object.values(motionClip.assets).filter((a) => a.ext === 'woff2');
      expect(fontAssets).toHaveLength(1);
      expect(motionClip.source.bytes).toBeLessThan(4096);
    } finally {
      await runtime.shutdown();
    }
  });

  it('rejects reserved parameter keys (__proto__, constructor, prototype) and standalone motion.md without manifest.json', async () => {
    expect(() =>
      convertHyperframesMotion(`<!doctype html><html data-composition-variables='[{"id":"__proto__","type":"string","default":"x"}]'><body>
        <div data-composition-id="p" data-width="640" data-height="360" data-duration="2"></div>
        <script>const tl = gsap.timeline({ paused: true }); window.__timelines["p"] = tl;</script>
      </body></html>`),
    ).toThrow(/variable id "__proto__" is missing, invalid or duplicated/);

    const root = await makeTempRoot();
    const noteOnlyDir = join(root, 'note-only');
    const stageDir = join(root, 'stage');
    await mkdir(noteOnlyDir, { recursive: true });
    await mkdir(stageDir, { recursive: true });
    await writeFile(join(noteOnlyDir, 'motion.md'), '# Production note only\n');

    const runtime = new HostRuntime({ emit: () => undefined });
    try {
      const res = await runtime.dispatch('editor.prepareMotionImport', {
        sourceDirectory: noteOnlyDir,
        stageDirectory: stageDir,
      });
      expect(res).toMatchObject({ kind: 'error', reason: 'missing' });
    } finally {
      await runtime.shutdown();
    }
  });

  it('rejects video-only MP4 container renamed to .m4a and returns typed unsupported/invalid reasons', async () => {
    const root = await makeTempRoot();
    const sourceDir = join(root, 'bad-audio');
    const stageDir = join(root, 'stage');
    await mkdir(sourceDir, { recursive: true });
    await mkdir(stageDir, { recursive: true });

    const fakeM4a = Buffer.from([0x00, 0x00, 0x00, 0x14, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0, 0, 0, 0, 0]);
    await writeFile(join(sourceDir, 'fake.m4a'), fakeM4a);
    await writeFile(join(sourceDir, 'scene.html'), `<!doctype html><html><body>
      <div data-composition-id="s" data-width="640" data-height="360" data-duration="2" data-fps="30"></div>
      <script>const tl = gsap.timeline({ paused: true }); tl.to({}, { duration: 1 }, 0); window.__timelines["s"] = tl;</script>
    </body></html>`);
    await writeFile(join(sourceDir, 'index.html'), `<!doctype html><html><body>
      <div data-composition-id="r" data-width="640" data-height="360" data-duration="2" data-fps="30">
        <div class="clip" data-composition-id="s" data-composition-src="scene.html" data-start="0" data-duration="2"></div>
        <audio src="fake.m4a" data-start="0" data-duration="2"></audio>
      </div>
    </body></html>`);

    const runtime = new HostRuntime({ emit: () => undefined });
    try {
      const res = await runtime.dispatch('editor.prepareMotionImport', {
        sourceDirectory: sourceDir,
        stageDirectory: stageDir,
      });
      expect(res).toMatchObject({ kind: 'error', reason: 'invalid' });
    } finally {
      await runtime.shutdown();
    }

    expect(() =>
      parseHyperframesEntry(`<!doctype html><html><body>
        <div data-composition-id="r" data-width="640" data-height="360" data-duration="2" data-fps="30">
          <div class="clip" data-composition-id="s" data-composition-src="scene.html" data-start="0.5" data-duration="1.5"></div>
        </div>
      </body></html>`),
    ).toThrow();
  });

  it('runs editor.prepareMotionImport off HostRuntime.tail, enforces bounded concurrency, and survives timeout', async () => {
    const root = await makeTempRoot();
    const sourceDir = join(root, 'source');
    const stage1 = join(root, 'stage1');
    const stage2 = join(root, 'stage2');
    const stage3 = join(root, 'stage3');
    const activeProjDir = join(root, 'active-project');
    const activeWiring = join(root, 'active-wiring');
    const activeBlobs = join(root, 'active-blobs');
    await Promise.all([
      mkdir(sourceDir, { recursive: true }),
      mkdir(stage1, { recursive: true }),
      mkdir(stage2, { recursive: true }),
      mkdir(stage3, { recursive: true }),
      mkdir(activeProjDir, { recursive: true }),
      mkdir(activeWiring, { recursive: true }),
      mkdir(activeBlobs, { recursive: true }),
    ]);
    await writeFile(join(sourceDir, 'index.html'), `<!doctype html><html><body>
      <div data-composition-id="c" data-width="640" data-height="360" data-duration="2" data-fps="30"></div>
      <script>const tl = gsap.timeline({ paused: true }); tl.to({}, { duration: 1 }, 0); window.__timelines["c"] = tl;</script>
    </body></html>`);

    const runtime = new HostRuntime({ emit: () => undefined });
    try {
      await runtime.dispatch('project.create', { projectDir: activeProjDir, title: 'Active' });
      const { projectId } = (await runtime.dispatch('project.open', {
        projectDir: activeProjDir,
        wiringDir: activeWiring,
        blobDir: activeBlobs,
        clientId: 'client-1',
        actor: 'person:1',
      })) as { projectId: string };

      const p1 = runtime.dispatch('editor.prepareMotionImport', { sourceDirectory: sourceDir, stageDirectory: stage1 });
      const p2 = runtime.dispatch('editor.prepareMotionImport', { sourceDirectory: sourceDir, stageDirectory: stage2 });
      const p3 = runtime.dispatch('editor.prepareMotionImport', { sourceDirectory: sourceDir, stageDirectory: stage3 });
      const editPromise = runtime.dispatch('timeline.edit', {
        projectId,
        actor: 'person:1',
        clientId: 'client-1',
        ops: [{ op: 'track_add', id: 'v1', kind: 'video', name: 'Video 1' }],
      });

      await expect(p3).rejects.toMatchObject({ code: 'busy' });
      const [r1, r2, editRes] = await Promise.all([p1, p2, editPromise]);
      expect(r1).toMatchObject({ kind: 'project' });
      expect(r2).toMatchObject({ kind: 'project' });
      expect(editRes).toMatchObject({ applied: 1 });

      const stageTimeout = await mkdtemp(join(root, 'stage-timeout-'));
      await expect(
        runtime.dispatch('editor.prepareMotionImport', { sourceDirectory: sourceDir, stageDirectory: stageTimeout }, -10),
      ).rejects.toMatchObject({ code: 'timeout' });

      const postTimeoutRead = await runtime.dispatch('timeline.read', { projectId });
      expect(postTimeoutRead).toMatchObject({ tracks: [expect.objectContaining({ id: 'v1' })] });
    } finally {
      await runtime.shutdown();
    }
  });
});
