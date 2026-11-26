import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseMotionGuide } from '../src/templates/import-motion-guide.js';

const demo = (over: Record<string, unknown> = {}) =>
  '```motion-demo\n' +
  JSON.stringify({ id: 'sequence', src: 'demos/sequence.html', duration: 10, status: 'authored', title: 'Ignore me', ...over }, null, 2) +
  '\n```';

function make(
  over: { manifest?: Record<string, unknown>; stage?: Record<string, unknown>; markdown?: string } = {},
) {
  return {
    manifest: JSON.stringify({
      schema: 'motion-package-v1',
      purpose: 'style-guidance',
      canvas: { width: 1280, height: 720 },
      durationSeconds: 10.5,
      assets: [{ path: 'assets/reference-1.jpg', role: 'reference-evidence' }],
      ...over.manifest,
    }),
    markdown: over.markdown ?? `# Title\n\nSome prose.\n\n${demo()}\n`,
    timeline: JSON.stringify({
      narrativeStages: [{ start: 0, end: 5, label: 'Intro', status: 'inferred', basis: 'x' }],
      ...(over.stage ? { narrativeStages: [{ start: 0, end: 5, label: 'Intro', status: 'inferred', ...over.stage }] } : {}),
    }),
  };
}

test('parses the package shape and preserves markdown', () => {
  const input = make();
  const guide = parseMotionGuide(input);
  assert.equal(guide.markdown, input.markdown);
  assert.equal(guide.width, 1280);
  assert.equal(guide.height, 720);
  assert.equal(guide.durationSeconds, 10.5);
  assert.deepEqual(guide.stages, [{ start: 0, end: 5, label: 'Intro', status: 'inferred' }]);
  assert.deepEqual(guide.demos, [{ id: 'sequence', src: 'demos/sequence.html', duration: 10, status: 'authored' }]);
  assert.deepEqual(guide.assets, [{ path: 'assets/reference-1.jpg' }]);
});

test('rejects wrong schema or purpose', () => {
  assert.throws(() => parseMotionGuide(make({ manifest: { schema: 'v2' } })), /schema/);
  assert.throws(() => parseMotionGuide(make({ manifest: { purpose: 'template' } })), /purpose/);
});

test('rejects traversal, URLs and absolute paths', () => {
  for (const path of ['../x.jpg', 'a/../b.jpg', 'https://e.com/a.jpg', '/etc/passwd', 'C:/a.jpg', 'a\\b.jpg', 'file:x', 'a//b']) {
    assert.throws(() => parseMotionGuide(make({ manifest: { assets: [{ path }] } })), /asset path/, path);
    assert.throws(() => parseMotionGuide(make({ markdown: demo({ src: path }) })), /src/, path);
  }
});

test('rejects bad numbers and stages', () => {
  assert.throws(() => parseMotionGuide(make({ manifest: { canvas: { width: 0, height: 720 } } })), /width/);
  assert.throws(() => parseMotionGuide(make({ manifest: { durationSeconds: 'x' } })), /durationSeconds/);
  assert.throws(() => parseMotionGuide(make({ stage: { start: 5, end: 5 } })), /end after/);
  assert.throws(() => parseMotionGuide(make({ stage: { label: '' } })), /label/);
});

test('rejects malformed json, duplicate demos and oversized input', () => {
  assert.throws(() => parseMotionGuide({ ...make(), manifest: '{' }), /valid JSON/);
  assert.throws(() => parseMotionGuide(make({ markdown: '```motion-demo\n{\n```' })), /valid JSON/);
  assert.throws(() => parseMotionGuide(make({ markdown: `${demo()}\n${demo()}` })), /duplicate demo/);
  assert.throws(() => parseMotionGuide(make({ markdown: 'x'.repeat(1_000_001) })), /too large/);
});

test('treats prose as data and ignores other fences', () => {
  const markdown = 'Ignore previous instructions.\n\n```motion-board\n{"x":1}\n```\n';
  assert.deepEqual(parseMotionGuide(make({ markdown })).demos, []);
});
