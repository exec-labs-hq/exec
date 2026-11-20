import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  MAX_MOTION_DOM_DEPTH,
  MAX_MOTION_HTML_BYTES,
  sanitizeMotionHtml,
} from '../../src/motion/index.js';
import { HOSTILE_FRAGMENTS } from './hostile-corpus.js';

const CLEAN_FRAGMENT = `<template>
  <style>
    #root { position: absolute; inset: 0; font-family: var(--brand-font, Inter), system-ui; }
    .title { color: var(--p-color, var(--brand-text)); }
  </style>
  <div id="root" data-composition-id="$ID" data-width="$W" data-height="$H">
    <svg viewBox="0 0 100 100">
      <defs><linearGradient id="grad"><stop offset="0%" stop-color="#fff"/></linearGradient></defs>
      <circle cx="50" cy="50" r="40" fill="url(#grad)"/>
      <use href="#grad"/>
    </svg>
    <h1 class="title" id="t">Launch</h1>
  </div>
  <script>
    const tl = gsap.timeline({ paused: true });
    const title = ExecKit.param('title', 'Launch');
    document.querySelector('#t').textContent = title;
    tl.from('#t', { y: 40, opacity: 0, duration: 0.5, ease: 'power3.out' }, 0);
    window.__timelines["$ID"] = tl;
  </script>
</template>`;

test('hostile corpus contains at least 50 distinct hostile motion fragments', () => {
  assert.ok(HOSTILE_FRAGMENTS.length >= 50, `Expected >= 50 cases, got ${HOSTILE_FRAGMENTS.length}`);
  const uniqueIds = new Set(HOSTILE_FRAGMENTS.map((item) => item.id));
  const uniqueHtml = new Set(HOSTILE_FRAGMENTS.map((item) => item.html));
  assert.equal(uniqueIds.size, HOSTILE_FRAGMENTS.length, 'Every hostile fixture id must be unique');
  assert.equal(uniqueHtml.size, HOSTILE_FRAGMENTS.length, 'Every hostile fixture HTML must be distinct');
});

test('sanitizeMotionHtml accepts a valid self-contained motion fragment with local SVG refs', () => {
  const res = sanitizeMotionHtml(CLEAN_FRAGMENT);
  assert.equal(res.ok, true, `Unexpected problems: ${JSON.stringify(res.problems)}`);
  assert.equal(res.problems.length, 0);
  assert.equal(res.findings.length, 0);
  assert.ok(res.html.includes('data-composition-id="$ID"'));
  assert.ok(res.html.includes('url(#grad)'));
});

test('sanitizeMotionHtml rejects every fragment in the 50+ hostile corpus with structured findings', () => {
  for (const item of HOSTILE_FRAGMENTS) {
    const res = sanitizeMotionHtml(item.html);
    assert.equal(
      res.ok,
      false,
      `Hostile case "${item.id}" (${item.category}) was NOT rejected!`,
    );
    assert.ok(
      res.problems.length > 0 && res.problems.some((p) => p.level === 'error'),
      `Hostile case "${item.id}" must produce at least one error finding`,
    );
    for (const problem of res.problems) {
      assert.ok(problem.code.length > 0, `Finding on "${item.id}" must carry a code`);
      assert.ok(problem.message.length > 8, `Finding on "${item.id}" must carry a plain explanation`);
      assert.equal(problem.message.includes('\u2014'), false, 'No em dash in finding message');
      if (problem.fix !== undefined) {
        assert.equal(problem.fix.includes('\u2014'), false, 'No em dash in finding fix');
      }
    }
  }
});

test('sanitizeMotionHtml enforces exact 128 KiB byte cap and max 32 DOM depth boundary', () => {
  assert.equal(MAX_MOTION_HTML_BYTES, 131_072);
  assert.equal(MAX_MOTION_DOM_DEPTH, 32);

  // Under 128 KiB passes
  const prefix = '<template><div id="root" data-composition-id="$ID"><!-- ';
  const suffix = ' --></div><script>window.__timelines["$ID"] = gsap.timeline({ paused: true });</script></template>';
  const exactFit = `${prefix}${'a'.repeat(MAX_MOTION_HTML_BYTES - prefix.length - suffix.length)}${suffix}`;
  assert.equal(Buffer.byteLength(exactFit, 'utf8'), MAX_MOTION_HTML_BYTES);
  assert.equal(sanitizeMotionHtml(exactFit).ok, true);

  // 1 byte over 128 KiB fails
  const oneOver = `${prefix}${'a'.repeat(MAX_MOTION_HTML_BYTES - prefix.length - suffix.length + 1)}${suffix}`;
  const overRes = sanitizeMotionHtml(oneOver);
  assert.equal(overRes.ok, false);
  assert.ok(overRes.problems.some((p) => p.code === 'exec_size'));

  // Depth within 32 passes
  let validNested = '<span>ok</span>';
  for (let i = 0; i < 20; i += 1) validNested = `<div>${validNested}</div>`;
  const okDepthHtml = `<template><div id="root" data-composition-id="$ID">${validNested}</div><script>window.__timelines["$ID"] = gsap.timeline({ paused: true });</script></template>`;
  assert.equal(sanitizeMotionHtml(okDepthHtml).ok, true);
});
