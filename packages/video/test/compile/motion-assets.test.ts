import assert from 'node:assert/strict';
import test from 'node:test';
import { instantiate } from '../../src/blocks/index.js';
import { compile, type MediaUse } from '../../src/compile/index.js';
import { buildTimelinePlan, type MotionClip, type SourceRef, type Timeline } from '../../src/model/index.js';
import { createTestOptions, HASH_IMG_A, HASH_MOT_A, makeMotionClip } from './fixtures.js';

const HASH_LOGO = '7'.repeat(40);
const HASH_FRAME = '8'.repeat(40);
const HASH_MARKUP = '9'.repeat(40);

test('compile resolves MotionClip.assets hashes via options.resolveMedia for logo-sting, end-card, and ui-demo in preview and capture', () => {
  const stingInst = instantiate('logo-sting', {}, { width: 1920, height: 1080 });
  const endInst = instantiate('end-card', { headline: 'Ship today' }, { width: 1920, height: 1080 });
  const demoInst = instantiate('ui-demo', {}, { width: 1920, height: 1080 });

  const stingHash = 'a'.repeat(40);
  const endHash = 'b'.repeat(40);
  const demoHash = 'c'.repeat(40);

  const clips: MotionClip[] = [
    makeMotionClip({
      id: 'sting_1',
      blockId: 'logo-sting',
      start: 0,
      dur: 75,
      source: { hash: stingHash, ext: 'html', bytes: stingInst.html.length },
      paramDefs: stingInst.paramDefs,
      params: { ...stingInst.params, logo: 'node:logo' },
      assets: { logo: { hash: HASH_LOGO, ext: 'png', w: 256, h: 256, node: 'node:logo' } },
      scope: 'full',
    }),
    makeMotionClip({
      id: 'end_1',
      blockId: 'end-card',
      start: 75,
      dur: 120,
      source: { hash: endHash, ext: 'html', bytes: endInst.html.length },
      paramDefs: endInst.paramDefs,
      params: endInst.params,
      assets: { logo: { hash: HASH_IMG_A, ext: 'webp', w: 320, h: 120 } },
      scope: 'full',
    }),
    makeMotionClip({
      id: 'demo_1',
      blockId: 'ui-demo',
      start: 195,
      dur: 240,
      source: { hash: demoHash, ext: 'html', bytes: demoInst.html.length },
      paramDefs: demoInst.paramDefs,
      params: { ...demoInst.params, frame: 'node:screen' },
      assets: { frame: { hash: HASH_FRAME, ext: 'png', w: 1280, h: 800, node: 'node:screen' } },
      scope: 'full',
    }),
  ];

  const timeline: Timeline = {
    settings: { width: 1920, height: 1080, fps: 30 },
    tracks: [{ id: 'trk_m1', kind: 'motion', name: 'Motion', order: 0, muted: false, locked: false, gainDb: 0 }],
    clips,
  };
  const plan = buildTimelinePlan(timeline);
  const motionFragments = {
    [stingHash]: stingInst.html,
    [endHash]: endInst.html,
    [demoHash]: demoInst.html,
  };

  const previewCalls: Array<{ hash: string; ext: string; use: MediaUse }> = [];
  const preview = compile(
    plan,
    createTestOptions({ motionFragments }, { media: previewCalls, vendor: [] }),
  );

  const expectedStingPreview = `exec-studio://proj_test/media/${HASH_LOGO}.png`;
  const expectedEndPreview = `exec-studio://proj_test/media/${HASH_IMG_A}.webp`;
  const expectedDemoPreview = `exec-studio://proj_test/media/${HASH_FRAME}.png`;

  assert.ok(preview.html.includes(expectedStingPreview), 'logo-sting asset URL must be resolved into preview HTML variables');
  assert.ok(preview.html.includes(expectedEndPreview), 'end-card asset URL must be resolved into preview HTML variables');
  assert.ok(preview.html.includes(expectedDemoPreview), 'ui-demo frame asset URL must be resolved into preview HTML variables');
  assert.ok(!preview.html.includes('"logo":"node:logo"'), 'raw node id must be replaced by resolved URL');
  assert.deepEqual(
    preview.media.map((m) => `${m.hash}.${m.ext}`),
    [`${HASH_LOGO}.png`, `${HASH_IMG_A}.webp`, `${HASH_FRAME}.png`],
  );

  const capture = compile(plan, {
    mode: 'export',
    target: 'capture',
    motionFragments,
    resolveMedia(source: SourceRef): string {
      return `exec-job://job_99/media/${source.hash}.${source.ext}`;
    },
    resolveVendor(name): string {
      return `exec-job://job_99/vendor/${name}.js`;
    },
  });

  assert.ok(capture.html.includes(`exec-job://job_99/media/${HASH_LOGO}.png`));
  assert.ok(capture.html.includes(`exec-job://job_99/media/${HASH_IMG_A}.webp`));
  assert.ok(capture.html.includes(`exec-job://job_99/media/${HASH_FRAME}.png`));
});

test('compile does not overwrite ui-demo frame image param with .html markup blob assets', () => {
  const demoInst = instantiate('ui-demo', {}, {
    width: 1920,
    height: 1080,
    frameHtml: '<div data-name="CTA">Launch</div>',
  });
  const timeline: Timeline = {
    settings: { width: 1920, height: 1080, fps: 30 },
    tracks: [{ id: 'trk_m1', kind: 'motion', name: 'Motion', order: 0, muted: false, locked: false, gainDb: 0 }],
    clips: [
      makeMotionClip({
        id: 'demo_html',
        blockId: 'ui-demo',
        source: { hash: HASH_MOT_A, ext: 'html', bytes: demoInst.html.length },
        paramDefs: demoInst.paramDefs,
        params: demoInst.params,
        assets: { frameMarkup: { hash: HASH_MARKUP, ext: 'html', bytes: 32 } },
      }),
    ],
  };
  const compiled = compile(
    buildTimelinePlan(timeline),
    createTestOptions({ motionFragments: { [HASH_MOT_A]: demoInst.html } }),
  );
  assert.ok(!compiled.html.includes(`${HASH_MARKUP}.html`), 'html blob asset must not be injected as runtime variable URL');
  assert.ok(compiled.html.includes('data-name="CTA"'), 'inlined frame markup stays intact');
});
