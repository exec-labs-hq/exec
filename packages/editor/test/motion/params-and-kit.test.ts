import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { lintHyperframeHtml } from '@hyperframes/lint';
import { parseHTML } from 'linkedom';
import {
  buildExecKitSource,
  buildTimelinePlan,
  compile,
  EXEC_KIT_FILENAME,
  inferParamDefs,
  validateMotionParams,
  type ParamDef,
} from '../../src/index.js';
import { createTestOptions, HASH_MOT_A, makeMotionClip, makeVideoClip } from '../compile/fixtures.js';
import { FakeTimeline } from './fake-timeline.js';

const VENDOR_DIR = fileURLToPath(new URL('../../vendor', import.meta.url));

test('inferParamDefs and validateMotionParams infer types, apply explicitDefs, and validate values', () => {
  const html = `<template>
    <div id="root" data-composition-id="$ID"><h1 id="t">Hi</h1></div>
    <script>
      const title = ExecKit.param('headlineText', 'Launch Day');
      const accent = ExecKit.param('accent', '#ff5a1f');
      const count = ExecKit.param('targetCount', 120);
      const showCaret = ExecKit.param('caret', true);
      window.__timelines["$ID"] = gsap.timeline({ paused: true });
    </script>
  </template>`;

  const inferred = inferParamDefs(html);
  assert.deepEqual(
    inferred.map((d) => ({ key: d.key, type: d.type, default: d.default })),
    [
      { key: 'headlineText', type: 'text', default: 'Launch Day' },
      { key: 'accent', type: 'color', default: '#ff5a1f' },
      { key: 'targetCount', type: 'number', default: 120 },
      { key: 'caret', type: 'bool', default: true },
    ],
  );

  const explicit: ParamDef[] = [
    { key: 'align', type: 'enum', label: 'Align', default: 'center', options: ['left', 'center', 'right'] },
    { key: 'size', type: 'number', label: 'Size', default: 48, min: 16, max: 120 },
  ];
  assert.deepEqual(inferParamDefs(html, explicit), explicit);

  const valid = validateMotionParams(explicit, { size: 64 });
  assert.equal(valid.ok, true);
  assert.deepEqual(valid.params, { align: 'center', size: 64 });

  const badUndeclared = validateMotionParams(explicit, { unknownKey: 'x' });
  assert.equal(badUndeclared.ok, false);
  assert.ok(badUndeclared.problems.some((p) => p.code === 'exec_param_undeclared'));

  const badRange = validateMotionParams(explicit, { size: 500 });
  assert.equal(badRange.ok, false);
  assert.ok(badRange.problems.some((p) => p.level === 'error'));

  const badEnum = validateMotionParams(explicit, { align: 'justify' });
  assert.equal(badEnum.ok, false);
});

test('ExecKit vendor bundle runs deterministically in linkedom: param, rng, words, fit, countUp, typewriter, draw, stagger, canvasLoop, uiDemo', () => {
  assert.equal(EXEC_KIT_FILENAME, 'exec-kit.iife.js');
  const kitSource = buildExecKitSource();
  const vendoredSource = readFileSync(join(VENDOR_DIR, EXEC_KIT_FILENAME), 'utf8');
  assert.equal(vendoredSource, kitSource, 'vendor/exec-kit.iife.js must match buildExecKitSource()');
  assert.ok(Buffer.byteLength(kitSource, 'utf8') < 40 * 1024, 'ExecKit must stay under 40 KB');

  const { window, document } = parseHTML(`<!DOCTYPE html><html><body>
    <div id="root" style="--brand-primary: #3b82f6">
      <div id="m_c1" data-composition-id="m_c1" data-variable-values='{"title":"Alpha"}'>
        <h1 id="m_c1--h">Hello beta gamma</h1>
        <p id="m_c1--chars">Hi there</p>
        <p id="m_c1--lines">One two\nThree four</p>
        <div id="m_c1--num"></div>
        <div id="m_c1--tw"></div>
        <canvas id="m_c1--cv"></canvas>
        <svg><path id="m_c1--p" d="M0 0 L100 0"/></svg>
        <div id="m_c1--screen"><button data-name="CTA">Start</button><input data-name="Email"></div>
      </div>
      <div id="m_c2" data-composition-id="m_c2" data-variable-values='{"title":"Beta"}'></div>
    </div>
  </body></html>`);

  Object.assign(window, {
    window,
    document,
    globalThis: window,
    getComputedStyle: () => ({ getPropertyValue: (k: string) => (k === '--brand-primary' ? '#3b82f6' : '') }),
    __hfVariablesByComp: { m_c1: { title: 'Override Alpha', count: 250 }, m_c2: { title: 'Second Clip' } },
  });
  vm.runInNewContext(kitSource, window as unknown as vm.Context);

  const ExecKit = (window as unknown as { ExecKit: Record<string, unknown> }).ExecKit as {
    readonly id: string;
    _flush: (compId: string) => void;
    param: (k: string, fb?: unknown) => unknown;
    brand: (token: string) => string;
    rng: (seed: number) => () => number;
    words: (el: unknown, opts?: { mode?: 'words' | 'chars' | 'lines' }) => Array<{ textContent: string }>;
    fit: (el: unknown, opts: { maxWidth: number; maxHeight?: number; min?: number; max?: number }) => number;
    countUp: (tl: FakeTimeline, el: unknown, opts: Record<string, unknown>) => void;
    typewriter: (tl: FakeTimeline, el: unknown, text: string, opts?: Record<string, unknown>) => void;
    draw: (tl: FakeTimeline, pathEl: unknown, opts?: Record<string, unknown>) => void;
    stagger: (n: number, each: number, from?: 'start' | 'center' | 'end') => number[];
    canvasLoop: (cvOrTl: unknown, fnOrCv: unknown, maybeFn?: (ctx: unknown, t: number) => void) => void;
    uiDemo: { run: (tl: FakeTimeline, opts: Record<string, unknown>) => void };
  };

  (window as unknown as Record<string, unknown>).__execActiveComp = 'm_c1';
  assert.equal(ExecKit.id, 'm_c1');
  assert.equal(ExecKit.param('title', 'Fallback'), 'Override Alpha');
  assert.equal(ExecKit.param('missing', 99), 99);
  (window as unknown as Record<string, unknown>).__execActiveComp = 'm_c2';
  assert.equal(ExecKit.param('title', 'Fallback'), 'Second Clip');
  (window as unknown as Record<string, unknown>).__execActiveComp = 'm_c1';
  assert.equal(ExecKit.brand('primary'), '#3b82f6');

  const r1 = ExecKit.rng(42);
  const r2 = ExecKit.rng(42);
  assert.deepEqual([r1(), r1(), r1()], [r2(), r2(), r2()]);

  const hEl = document.querySelector('#m_c1--h')!;
  const wordSpans = Array.from(ExecKit.words(hEl, { mode: 'words' }));
  assert.deepEqual(wordSpans.map((s) => s.textContent), ['Hello', 'beta', 'gamma']);
  const charSpans = Array.from(ExecKit.words(document.querySelector('#m_c1--chars')!, { mode: 'chars' }));
  assert.equal(charSpans.length, 8);
  assert.equal(charSpans[2]!.textContent, '\u00a0');
  const lineSpans = Array.from(ExecKit.words(document.querySelector('#m_c1--lines')!, { mode: 'lines' }));
  assert.deepEqual(lineSpans.map((s) => s.textContent), ['One two', 'Three four']);

  const fitSize = ExecKit.fit(hEl, { maxWidth: 120, min: 14, max: 64 });
  assert.ok(fitSize >= 14 && fitSize <= 64);

  const tl = new FakeTimeline();
  const numEl = document.querySelector('#m_c1--num')!;
  ExecKit.countUp(tl, numEl, { from: 0, to: 100, at: 0, dur: 2, decimals: 0, prefix: '$', suffix: 'M' });
  tl.seek(1);
  assert.equal(numEl.textContent, '$50M');
  tl.seek(2);
  assert.equal(numEl.textContent, '$100M');

  const twEl = document.querySelector('#m_c1--tw')!;
  ExecKit.typewriter(tl, twEl, 'Exec', { at: 0, cps: 4, caret: false });
  tl.seek(0.5);
  assert.equal(twEl.textContent, 'Ex');
  tl.seek(1.0);
  assert.equal(twEl.textContent, 'Exec');

  const pathEl = document.querySelector('#m_c1--p')! as unknown as {
    getTotalLength?: () => number;
    style: Record<string, string>;
  };
  pathEl.getTotalLength = () => 100;
  ExecKit.draw(tl, pathEl, { at: 0, dur: 1 });
  assert.equal(pathEl.style.strokeDasharray, '100');

  const recordedTimes: number[] = [];
  const cvEl = document.querySelector('#m_c1--cv')! as unknown as { getContext?: (t: string) => unknown };
  cvEl.getContext = (kind: string) => (kind === '2d' ? {} : null);
  document.querySelector('#m_c1')!.setAttribute('data-duration', '3');
  // 2-arg canvasLoop called with un-prefixed '#cv' BEFORE window.__timelines['m_c1'] is registered:
  (window as unknown as Record<string, unknown>).__timelines = {};
  ExecKit.canvasLoop('#cv', (_ctx: unknown, t: number) => recordedTimes.push(Number(t.toFixed(2))));
  ((window as unknown as Record<string, Record<string, unknown>>).__timelines)!.m_c1 = tl;
  ExecKit._flush('m_c1');
  tl.seek(1.5);
  assert.deepEqual(recordedTimes, [0, 1.5]);

  assert.deepEqual(Array.from(ExecKit.stagger(3, 0.1, 'start')), [0, 0.1, 0.2]);

  const screenEl = document.querySelector('#m_c1--screen')!;
  ExecKit.uiDemo.run(tl, {
    root: screenEl,
    steps: [
      { t: 0.1, do: 'move', to: { name: 'Email' }, dur: 0.4 },
      { t: 0.6, do: 'type', into: { name: 'Email' }, text: 'hi@exec.app', cps: 20 },
      { t: 1.4, do: 'click', on: { name: 'CTA' } },
    ],
  });
  assert.ok(screenEl.querySelector('[data-exec-cursor]'), 'uiDemo.run must mount deterministic SVG cursor');
});

test('compile() inlines motion fragments with scoped CSS, namespaced IDs/SVG IDs, #exec-timeline-spec markers, and lints cleanly', async () => {
  const fragment = `<template>
    <style>
      #root { position: absolute; inset: 0; color: var(--p-accent, #fff); }
      #badge { fill: url(#grad); }
    </style>
    <div id="root" data-composition-id="$ID" data-width="$W" data-height="$H">
      <svg width="$W" height="$H">
        <defs><linearGradient id="grad"><stop offset="0%" stop-color="#fff"/></linearGradient></defs>
        <rect id="badge" width="100" height="40"/>
        <use href="#badge"/>
      </svg>
      <h1 id="headline"><span>Default</span></h1>
      <!--<script>fetch("https://evil.example")</script>--><!--<style>body{background:red}</style>-->
    </div>
    <script>
      const tl = gsap.timeline({ paused: true });
      const text = ExecKit.param('headline', 'Default');
      document.getElementById('headline').querySelector('span').textContent = text;
      tl.from('#root .badge-wrap, #headline span', { y: 20, opacity: 0, duration: 0.5 }, 0);
      window.__timelines["$ID"] = tl;
    </script>
  </template>`;

  const plan = buildTimelinePlan({
    settings: { width: 1920, height: 1080, fps: 30 },
    tracks: [
      { id: 'trk_v1', kind: 'video', name: 'Video', order: 0, muted: false, locked: false, gainDb: 0 },
      { id: 'trk_m1', kind: 'motion', name: 'Motion', order: 1, muted: false, locked: false, gainDb: 0 },
    ],
    clips: [
      makeVideoClip({ dur: 90, inMs: 0 }),
      makeMotionClip({
        id: 'mot_1',
        start: 15,
        dur: 60,
        params: { headline: 'Shipped', accent: '#22c55e' },
        paramDefs: [
          { key: 'headline', type: 'text', label: 'Headline', default: 'Default' },
          { key: 'accent', type: 'color', label: 'Accent', default: '#ffffff' },
        ],
      }),
      makeMotionClip({
        id: 'mot_2',
        start: 75,
        dur: 15,
        params: { headline: 'Second', accent: '#3b82f6' },
        paramDefs: [
          { key: 'headline', type: 'text', label: 'Headline', default: 'Default' },
          { key: 'accent', type: 'color', label: 'Accent', default: '#ffffff' },
        ],
      }),
    ],
  });

  const opts = createTestOptions({
    motionFragments: { [HASH_MOT_A]: fragment },
    resolveVendor: (name) => `/studio/video/${name === 'kit' ? 'exec-kit.iife.js' : name === 'gsap' ? 'gsap.min.js' : 'hf-runtime.iife.js'}`,
  });

  const res1 = compile(plan, opts);
  const res2 = compile(plan, opts);
  assert.equal(res1.html, res2.html, 'compile() with motion fragments must be byte-identical');
  assert.ok(res1.html.includes('/studio/video/exec-kit.iife.js'));
  assert.ok(res1.html.includes('data-composition-id="m_mot_1"'));
  assert.ok(res1.html.includes('data-variable-values=\'{"accent":"#22c55e","headline":"Shipped"}\''));
  assert.ok(res1.html.includes('style="--p-accent:#22c55e;--accent:#22c55e;--p-headline:Shipped;--headline:Shipped"'));
  assert.ok(res1.html.includes('[data-composition-id="m_mot_1"] { position: absolute; inset: 0; color: var(--p-accent, #fff); }'));
  assert.ok(res1.html.includes('id="m_mot_1--grad"'));
  assert.ok(res1.html.includes('id="m_mot_2--grad"'));
  assert.ok(res1.html.includes('url(#m_mot_1--grad)'));
  assert.ok(res1.html.includes('url(#m_mot_2--grad)'));
  assert.ok(res1.html.includes('href="#m_mot_1--badge"'));
  assert.ok(res1.html.includes("getElementById('m_mot_1--headline')"));
  assert.ok(res1.html.includes('#m_mot_1 .badge-wrap, #m_mot_1--headline span'));
  assert.ok(res1.html.includes('#m_mot_2 .badge-wrap, #m_mot_2--headline span'));
  assert.ok(res1.html.includes('ExecKit._flush("m_mot_1")'));
  assert.equal(res1.html.includes('evil.example'), false);
  assert.equal(res1.html.includes('background:red'), false);
  assert.match(res1.html, /\/\*__exec_motion:m_mot_1__\*\/\(function\((?:__rootWin)?\) \{[\s\S]*?\}\)\((?:window)?\);\/\*__exec_motion_end__\*\//u);
  assert.match(res1.html, /window\.__hfVariablesByComp\s*=\s*Object\.assign\(\{\},\s*window\.__hfVariablesByComp\s*\|\|\s*\{\},\s*(\{[\s\S]*?\})\);/u);
  assert.ok(res1.html.includes('__execActiveComp = "m_mot_1"'));
  assert.ok(res1.html.includes('window.__timelines["m_mot_1"] = tl;'));
  assert.equal(res1.html.includes('$ID'), false);
  assert.equal(res1.html.includes('$W'), false);
  assert.equal(res1.html.includes('$H'), false);

  const hfLint = await lintHyperframeHtml(res1.html, { host: 'studio' });
  assert.equal(hfLint.errorCount, 0, `HyperFrames lint errors: ${JSON.stringify(hfLint.findings)}`);
});
