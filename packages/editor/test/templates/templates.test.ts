import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildTemplateOps,
  buildTemplateTimeline,
  buildTimelinePlan,
  compile,
  getBlock,
  getTemplate,
  instantiate,
  listTemplates,
  lintMotionFragment,
  sanitizeMotionHtml,
  validate,
  validateMotionParams,
} from '../../src/index.js';

const IDS = ['agent-platform', 'assistant-intro', 'feature-spotlight', 'launch-film', 'data-story', 'vertical-teaser', 'agent-relay'];

test('the library ships its built-in templates, with sound only where authored', () => {
  const list = listTemplates();
  assert.deepEqual(list.map((t) => t.id), IDS);
  for (const t of list) {
    if (t.id === 'agent-relay') {
      assert.equal(t.music, undefined, 'Agent Relay keeps its unscored silence');
    } else {
      assert.ok(t.music && t.music.prompt.length > 20 && t.music.lengthS >= t.durationMs / 1000, t.id);
    }
    assert.equal('scenes' in t, false, 'the list is metadata only');
  }
  assert.equal(getTemplate('missing'), undefined);
});

for (const id of IDS) {
  test(`template [${id}]: ops build a valid timeline within each block's limits and params`, () => {
    const template = getTemplate(id)!;
    const ops = buildTemplateOps(template);
    assert.equal(ops.length, 1 + 3 + Number(Boolean(template.music)) + template.scenes.length);
    assert.ok(ops.length <= 64, 'fits one atomic timeline_edit batch');

    const { timeline, fragments } = buildTemplateTimeline(template);
    assert.deepEqual(validate(timeline), [], 'timeline invariants hold (no overlaps on a track)');
    const durationF = Math.round((template.durationMs / 1000) * 30);
    const preview = compile(buildTimelinePlan(timeline), {
      mode: 'preview',
      target: 'player',
      motionFragments: fragments,
      resolveMedia: () => '',
      resolveVendor: (name) => `/runtime/${name}.js`,
    });
    assert.equal(preview.durationF, durationF, 'the preview ends where the editable film says');
    assert.equal(preview.media.length, 0, 'built-in previews need no external media');

    for (const scene of template.scenes) {
      const block = getBlock(scene.block)!;
      assert.ok(scene.durMs >= block.minMs && scene.durMs <= block.maxMs, `${scene.block} ${scene.durMs}ms is in range`);
      const inst = instantiate(scene.block, scene.params ?? {});
      for (const key of Object.keys(scene.params ?? {})) {
        assert.equal(inst.params[key], scene.params![key], `${scene.block} accepts ${key}`);
      }
      assert.equal(validateMotionParams(inst.paramDefs, inst.params).ok, true, scene.block);
    }
  });
}

test('only the vertical template is 9:16, and every other template is 16:9', () => {
  for (const t of listTemplates()) assert.equal(t.aspect, t.id === 'vertical-teaser' ? '9:16' : '16:9');
  const ops = buildTemplateOps(getTemplate('vertical-teaser')!);
  assert.deepEqual(ops[0], { op: 'settings', width: 1080, height: 1920, fps: 30, require_empty: true });
});


test('Agent Relay starts as four independently editable scenes with no external assets', () => {
  const { timeline, fragments } = buildTemplateTimeline(getTemplate('agent-relay')!);
  const clips = timeline.clips.filter((clip) => clip.type === 'motion');
  assert.deepEqual(clips.map(({ name, start, dur, params }) => [name, start, dur, params.phase]), [
    ['Dispersed terminals', 0, 96, 'scatter'],
    ['Tether and gather', 96, 135, 'gather'],
    ['Focus on a request', 231, 129, 'focus'],
    ['Resolve and return', 360, 120, 'resolve'],
  ]);
  for (const clip of clips) {
    assert.ok(clip.paramDefs.some(({ key }) => key === 'needs_input'));
    assert.ok(clip.paramDefs.some(({ key }) => key === 'approval'));
    const fragment = fragments[clip.source.hash]!;
    assert.ok(sanitizeMotionHtml(fragment).ok);
    assert.deepEqual(lintMotionFragment(fragment, { paramDefs: clip.paramDefs, durationSec: clip.dur / 30 }), []);
    assert.deepEqual(clip.assets, {});
  }
});
