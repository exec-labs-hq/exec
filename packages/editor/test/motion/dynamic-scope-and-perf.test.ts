import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { parseHTML } from 'linkedom';

import {
  buildExecKitSource,
  buildTimelinePlan,
  compile,
  type CaptionWord,
  type MotionClip,
  type Timeline,
} from '../../src/index.js';
import { instantiate } from '../../src/blocks/index.js';
import { createTestOptions, HASH_MOT_A, makeCaptionClip, makeVideoClip } from '../compile/fixtures.js';
import { FakeTimeline } from './fake-timeline.js';

const HASH_MOT_B = 'b'.repeat(40);

test('dynamic selectors in gsap and document resolve per motion composition without cross-clip leakage', () => {
  const fragmentA = `<template>
    <div id="root" data-composition-id="$ID">
      <div class="row"><span id="v0">0</span><div id="bar-0"></div></div>
      <div class="row"><span id="v1">0</span><div id="bar-1"></div></div>
    </div>
    <script>
      const tl = gsap.timeline({ paused: true });
      const rows = document.querySelectorAll('.row');
      document.getElementById('bar-' + 0).setAttribute('data-rows', String(rows.length));
      for (let i = 0; i < 2; i++) {
        tl.from('.row:nth-child(' + (i + 1) + ')', { opacity: 0, x: -16, duration: 0.4 }, i * 0.1);
        tl.to('#bar-' + i, { scaleX: 0.8 + i * 0.1, duration: 1.0 }, 0.2);
        ExecKit.countUp(tl, document.querySelector('#v' + i), { from: 0, to: (i + 1) * 100, dur: 1.0, at: 0 });
      }
      window.__timelines["$ID"] = tl;
    </script>
  </template>`;

  const fragmentB = `<template>
    <div id="root" data-composition-id="$ID">
      <div class="row"><span id="v0">0</span><div id="bar-0"></div></div>
    </div>
    <script>
      const tl = gsap.timeline({ paused: true });
      const rows = document.querySelectorAll('.row');
      document.getElementById('bar-' + 0).setAttribute('data-rows', String(rows.length));
      ExecKit.countUp(tl, document.querySelector('#v' + 0), { from: 0, to: 999, dur: 1.0, at: 0 });
      window.__timelines["$ID"] = tl;
    </script>
  </template>`;

  const mkClip = (id: string, hash: string, start: number): MotionClip => ({
    id,
    type: 'motion',
    track: 'trk_m1',
    start,
    dur: 60,
    blockId: null,
    source: { hash, ext: 'html', bytes: 512 },
    revision: 1,
    params: {},
    paramDefs: [],
    assets: {},
    scope: 'overlay',
  });

  const plan = buildTimelinePlan({
    settings: { width: 1920, height: 1080, fps: 30 },
    tracks: [
      { id: 'trk_v1', kind: 'video', name: 'V1', order: 0, muted: false, locked: false, gainDb: 0 },
      { id: 'trk_m1', kind: 'motion', name: 'M1', order: 1, muted: false, locked: false, gainDb: 0 },
    ],
    clips: [makeVideoClip({ dur: 120, inMs: 0 }), mkClip('c1', HASH_MOT_A, 0), mkClip('c2', HASH_MOT_B, 60)],
  });

  const compiled = compile(
    plan,
    createTestOptions({ motionFragments: { [HASH_MOT_A]: fragmentA, [HASH_MOT_B]: fragmentB } }),
  );

  const timelines: Record<string, FakeTimeline> = {};
  const { window, document } = parseHTML(compiled.html);
  Object.assign(window, {
    window,
    document,
    globalThis: window,
    gsap: { timeline: () => new FakeTimeline(), set: () => {} },
    __timelines: timelines,
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
  });
  const ctx = vm.createContext(window);
  vm.runInContext(buildExecKitSource(), ctx);

  const motionRe = /\/\*__exec_motion:(m_[A-Za-z0-9_-]+)__\*\/([\s\S]*?)\/\*__exec_motion_end__\*\//gu;
  for (const m of compiled.html.matchAll(motionRe)) {
    vm.runInContext(m[2]!, ctx);
  }

  timelines['m_c1']!.seek(1.0);
  timelines['m_c2']!.seek(1.0);

  assert.equal(document.getElementById('m_c1--bar-0')?.getAttribute('data-rows'), '2');
  assert.equal(document.getElementById('m_c2--bar-0')?.getAttribute('data-rows'), '1');
  assert.equal(document.getElementById('m_c1--v0')?.textContent, '100');
  assert.equal(document.getElementById('m_c1--v1')?.textContent, '200');
  assert.equal(document.getElementById('m_c2--v0')?.textContent, '999');

  const c1StringTargets = timelines['m_c1']!.tweens
    .map((tw) => tw.target)
    .filter((t): t is string => typeof t === 'string');
  assert.ok(c1StringTargets.includes('#m_c1--bar-0'), `expected #m_c1--bar-0 in ${JSON.stringify(c1StringTargets)}`);
  assert.ok(c1StringTargets.includes('#m_c1--bar-1'), `expected #m_c1--bar-1 in ${JSON.stringify(c1StringTargets)}`);
  assert.ok(
    c1StringTargets.some((t) => t.includes('[data-composition-id="m_c1"]') && t.includes('.row:nth-child(1)')),
    `expected scoped .row selector in ${JSON.stringify(c1StringTargets)}`,
  );
});

test('bg-night and bg-mesh blocks use GPU-friendly radial gradients without full-screen CSS blur filters', () => {
  for (const id of ['bg-night', 'bg-mesh']) {
    const inst = instantiate(id, {}, { width: 1920, height: 1080 });
    assert.equal(inst.html.includes('blur('), false, `${id} should not use CSS blur() filter on full-frame backdrops`);
  }
});

test('karaoke caption active word highlight keeps scale <= 1.03 so long words preserve inter-word gap', () => {
  const words: CaptionWord[] = [
    { ms: 0, dur: 450, text: 'workflows.' },
    { ms: 480, dur: 450, text: 'Ship' },
  ];
  const timeline: Timeline = {
    settings: { width: 1920, height: 1080, fps: 30 },
    tracks: [
      { id: 'trk_v1', kind: 'video', name: 'V1', order: 0, muted: false, locked: false, gainDb: 0 },
      { id: 'trk_c1', kind: 'caption', name: 'C1', order: 1, muted: false, locked: false, gainDb: 0 },
    ],
    clips: [
      makeVideoClip({ dur: 60, inMs: 0 }),
      makeCaptionClip({
        id: 'cap_k',
        track: 'trk_c1',
        start: 0,
        dur: 30,
        words,
        style: 'karaoke',
      }),
    ],
  };
  const compiled = compile(buildTimelinePlan(timeline), createTestOptions());
  const scaleMatches = [...compiled.html.matchAll(/scale:\s*([0-9.]+)/gu)].map((m) => Number(m[1]));
  assert.ok(scaleMatches.length > 0, 'expected scale in karaoke caption tweens');
  for (const s of scaleMatches) {
    assert.ok(s <= 1.03, `karaoke scale ${s} exceeds 1.03 and collides across 0.28em word gap`);
  }
});
