import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildTemplateTimeline,
  buildTimelinePlan,
  compile,
  evaluateTimelineFindings,
  getTemplate,
  isMotionScene,
  planExport,
  sampleScenePose,
  SCENE_TICKS,
  validate,
  type MotionClip,
  type SceneLayer,
} from '../../src/index.js';

function relayFocus() {
  const { timeline, fragments } = buildTemplateTimeline(getTemplate('agent-relay')!);
  const clip = timeline.clips.find((item): item is MotionClip => item.type === 'motion' && item.params.phase === 'focus');
  assert.ok(clip?.scene);
  timeline.clips = [clip];
  const review = clip.scene.layers.find((layer) => layer.name === 'Review card');
  assert.ok(review);
  return { timeline, clip, fragments, review, scene: clip.scene };
}

function scriptsFor(html: string, compId: string): string[] {
  return [...html.matchAll(/\/\*__exec_motion:([^*]+)__\*\/([\s\S]*?)\/\*__exec_motion_end__\*\//g)]
    .filter((match) => match[1] === compId)
    .map((match) => match[2]!);
}

test('Agent Relay retimes the same authored layer at preview and capture boundaries', () => {
  const { timeline, clip, scene, review, fragments } = relayFocus();
  const defaultOpacity = sampleScenePose(review, 4500).opacity;
  assert.ok(defaultOpacity > 0 && defaultOpacity < 1);
  assert.equal(sampleScenePose(review, 5701).opacity, 1);

  clip.params.headline = 'Edited by hand';
  review.start = 4800;
  assert.equal(sampleScenePose(review, 4500).opacity, 0);
  assert.ok(sampleScenePose(review, 5200).opacity > 0);
  assert.equal(sampleScenePose(review, SCENE_TICKS).opacity, 1);
  assert.ok(isMotionScene(scene));

  const plan = buildTimelinePlan(timeline);
  const options = { motionFragments: fragments, resolveMedia: () => '', resolveVendor: () => '' };
  const preview = compile(plan, { ...options, mode: 'preview', target: 'player' });
  const startF = clip.start + 21;
  const capture = compile(plan, { ...options, mode: 'export', target: 'capture', range: { startF, endF: clip.start + clip.dur } });
  const id = `m_${clip.id}`;
  const previewScripts = scriptsFor(preview.html, id);
  assert.equal(previewScripts.length, 2);
  assert.deepEqual(scriptsFor(capture.html, id), previewScripts);
  assert.match(previewScripts[1]!, /document\.getElementById\("m_\w+--detail"\)/);
  assert.match(capture.html, /data-media-start="0\.7"/);
  assert.match(capture.html, /data-scene-duration="4\.3"/);
  assert.match(capture.html, /Edited by hand/);
});

test('scene image assets are compiled, checked, and handed to export', () => {
  const { timeline, scene, fragments } = relayFocus();
  const source = { hash: 'a'.repeat(40), ext: 'png' };
  const base = {
    x: 60, y: 250, width: 360, height: 180, start: 0, end: SCENE_TICKS,
    keyframes: [{ at: 0, x: 0, y: 0, scale: 1, rotation: 0, opacity: 1, ease: 'linear' as const }],
  };
  const image: SceneLayer = { ...base, kind: 'image', id: 'custom-image', name: 'Custom image', source };
  const text: SceneLayer = {
    ...base, kind: 'text', id: 'custom-copy', name: 'Custom copy', text: '<b>Proof & notes</b>', color: '#d5f97a', fontSize: 40,
  };
  scene.layers.push(image, text);
  assert.deepEqual(validate(timeline), []);
  assert.ok(evaluateTimelineFindings(timeline, { registeredHashes: new Set() }).some(({ code }) => code === 'missing_media'));
  assert.ok(!evaluateTimelineFindings(timeline, { registeredHashes: new Set([source.hash]) }).some(({ code }) => code === 'missing_media'));

  const plan = buildTimelinePlan(timeline);
  const result = compile(plan, {
    mode: 'preview',
    motionFragments: fragments,
    resolveMedia: (ref) => `exec-studio://cp_test/${ref.hash}.${ref.ext}`,
    resolveVendor: () => '',
  });
  assert.deepEqual(result.media, [source]);
  assert.deepEqual(planExport(plan).media, [source]);
  assert.match(result.html, /<img [^>]*data-scene-layer="custom-image"/);
  assert.match(result.html, /&lt;b&gt;Proof &amp; notes&lt;\/b&gt;/);
});

test('export cache keys change with renderable scene edits but ignore the edit revision', () => {
  const { timeline, scene, review } = relayFocus();
  const before = planExport(buildTimelinePlan(timeline)).planHash;
  scene.revision += 1;
  assert.equal(planExport(buildTimelinePlan(timeline)).planHash, before);
  review.start = 5200;
  assert.notEqual(planExport(buildTimelinePlan(timeline)).planHash, before);
});

test('scene validation rejects keyframes out of order and unbound image payloads', () => {
  const { timeline, scene, review } = relayFocus();
  review.keyframes[1]!.at = 0;
  assert.equal(isMotionScene(scene), false);
  assert.ok(validate(timeline).some(({ code }) => code === 'motion'));
  assert.throws(() => compile(buildTimelinePlan(timeline), { mode: 'preview', resolveMedia: () => '', resolveVendor: () => '' }));
  const image = {
    id: 'image', name: 'Image', kind: 'image', x: 0, y: 0, width: 180, height: 120, start: 0, end: SCENE_TICKS,
    keyframes: [review.keyframes[0]],
    source: { hash: 'a'.repeat(40), ext: 'png' },
  };
  assert.equal(isMotionScene({ ...scene, layers: [image] }), true);
  assert.equal(isMotionScene({ ...scene, layers: [{ ...image, source: { ...image.source, url: 'https://example.invalid' } }] }), false);
  assert.equal(isMotionScene({ ...scene, layers: [{ ...image, source: { ...image.source, ext: 'svg' } }] }), false);
});
