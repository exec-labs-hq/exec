import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lintMotionFragment } from '../../src/lint/index.js';
import type { ParamDef } from '../../src/model/types.js';

function makeFragment(opts: { css?: string; markup?: string; script?: string } = {}): string {
  const css = opts.css ?? '#root { position: absolute; inset: 0; } .title { color: var(--p-accent, #fff); }';
  const markup = opts.markup ?? '<h1 id="t" class="title">Launch</h1>';
  const script =
    opts.script ??
    [
      'const tl = gsap.timeline({ paused: true });',
      'const title = ExecKit.param("title", "Launch");',
      'document.querySelector("#t").textContent = title;',
      'tl.from("#t", { y: 24, opacity: 0, duration: 0.6, ease: "power3.out" }, 0);',
      'window.__timelines["$ID"] = tl;',
    ].join('\n');
  return `<template>\n<style>${css}</style>\n<div id="root" data-composition-id="$ID" data-width="$W" data-height="$H">${markup}</div>\n<script>${script}</script>\n</template>`;
}

const DECLARED_DEFS: readonly ParamDef[] = [
  { key: 'title', type: 'text', label: 'Title', default: 'Launch' },
  { key: 'accent', type: 'color', label: 'Accent', default: '#ffffff' },
];

test('lintMotionFragment returns zero findings for a clean deterministic fragment', () => {
  const findings = lintMotionFragment(makeFragment(), {
    paramDefs: DECLARED_DEFS,
    durationSec: 3,
    fps: 30,
  });
  assert.deepEqual(findings, []);
});

test('exec_webkit_unsupported flags backdrop-filter, -webkit-backdrop-filter, mix-blend-mode, media tags, and WebGL/WebGPU', () => {
  const cases = [
    makeFragment({ css: '#root { position: absolute; inset: 0; backdrop-filter: blur(12px); }' }),
    makeFragment({ markup: '<div style="-webkit-backdrop-filter: blur(8px)">glass</div><h1 id="t">Hi</h1>' }),
    makeFragment({ css: '#root { position: absolute; inset: 0; } #t { mix-blend-mode: screen; }' }),
    makeFragment({ markup: '<video src="clip.mp4"></video><h1 id="t">Hi</h1>' }),
    makeFragment({ markup: '<audio src="clip.mp3"></audio><h1 id="t">Hi</h1>' }),
    makeFragment({
      markup: '<canvas id="c"></canvas><h1 id="t">Hi</h1>',
      script: [
        'const gl = document.querySelector("#c").getContext("webgl");',
        'const tl = gsap.timeline({ paused: true });',
        'const title = ExecKit.param("title", "Launch");',
        'window.__timelines["$ID"] = tl;',
      ].join('\n'),
    }),
    makeFragment({
      markup: '<canvas id="c"></canvas><h1 id="t">Hi</h1>',
      script: [
        'const gl2 = document.querySelector("#c").getContext("webgl2");',
        'const tl = gsap.timeline({ paused: true });',
        'window.__timelines["$ID"] = tl;',
      ].join('\n'),
    }),
    makeFragment({
      markup: '<canvas id="c"></canvas><h1 id="t">Hi</h1>',
      script: [
        'const gpu = document.querySelector("#c").getContext("webgpu");',
        'const tl = gsap.timeline({ paused: true });',
        'window.__timelines["$ID"] = tl;',
      ].join('\n'),
    }),
  ];

  for (const html of cases) {
    const findings = lintMotionFragment(html);
    assert.ok(
      findings.some((f) => f.code === 'exec_webkit_unsupported' && f.level === 'error'),
      `Expected exec_webkit_unsupported error on:\n${html}\nGot: ${JSON.stringify(findings)}`,
    );
  }

  // 2D canvas with ExecKit.canvasLoop IS supported
  const valid2d = makeFragment({
    markup: '<canvas id="c" width="200" height="100"></canvas><h1 id="t" class="title">Hi</h1>',
    script: [
      'const tl = gsap.timeline({ paused: true });',
      'const title = ExecKit.param("title", "Launch");',
      'ExecKit.canvasLoop(document.querySelector("#c"), (ctx, t) => { ctx.clearRect(0, 0, 200, 100); void t; });',
      'tl.to("#t", { opacity: 1, duration: 1 }, 0);',
      'window.__timelines["$ID"] = tl;',
    ].join('\n'),
  });
  assert.deepEqual(lintMotionFragment(valid2d, { paramDefs: DECLARED_DEFS, durationSec: 3 }), []);
});

test('exec_no_network flags remote URLs and network APIs', () => {
  const remoteCss = makeFragment({ css: '@import url("https://fonts.googleapis.com/css2?family=Inter");' });
  const remoteSrcset = makeFragment({ markup: '<img srcset="local.png 1x, https://evil.example/2x.png 2x"><h1 id="t">Hi</h1>' });
  const remoteFetch = makeFragment({
    script: 'fetch("https://example.com");\nconst tl = gsap.timeline({ paused: true });\nwindow.__timelines["$ID"] = tl;',
  });
  for (const html of [remoteCss, remoteSrcset, remoteFetch]) {
    const findings = lintMotionFragment(html);
    assert.ok(findings.some((f) => f.code === 'exec_no_network' && f.level === 'error'));
  }
});

test('exec_nondeterministic flags Math.random, Date.now, performance.now, timers, rAF, play(), and repeat:-1', () => {
  const scripts = [
    'const r = Math.random();\nconst tl = gsap.timeline({ paused: true });\nwindow.__timelines["$ID"] = tl;',
    'const now = Date.now();\nconst tl = gsap.timeline({ paused: true });\nwindow.__timelines["$ID"] = tl;',
    'const p = performance.now();\nconst tl = gsap.timeline({ paused: true });\nwindow.__timelines["$ID"] = tl;',
    'setTimeout(() => {}, 10);\nconst tl = gsap.timeline({ paused: true });\nwindow.__timelines["$ID"] = tl;',
    'setInterval(() => {}, 10);\nconst tl = gsap.timeline({ paused: true });\nwindow.__timelines["$ID"] = tl;',
    'requestAnimationFrame(() => {});\nconst tl = gsap.timeline({ paused: true });\nwindow.__timelines["$ID"] = tl;',
    'const tl = gsap.timeline({ paused: true });\ntl.play();\nwindow.__timelines["$ID"] = tl;',
    'const tl = gsap.timeline({ paused: true });\ntl.to("#t", { opacity: 0, repeat: -1, duration: 1 }, 0);\nwindow.__timelines["$ID"] = tl;',
  ];
  for (const script of scripts) {
    const findings = lintMotionFragment(makeFragment({ script }));
    assert.ok(
      findings.some((f) => f.code === 'exec_nondeterministic' && f.level === 'error'),
      `Expected exec_nondeterministic for:\n${script}`,
    );
  }
});

test('exec_timeline_missing, exec_param_undeclared, exec_param_unused, exec_duration_overrun, exec_size, and host visibility rules', () => {
  // Missing timeline registration
  const missingTl = lintMotionFragment(
    makeFragment({ script: 'const tl = gsap.timeline({ paused: true });\ntl.to("#t", { opacity: 1, duration: 0.5 }, 0);' }),
  );
  assert.ok(missingTl.some((f) => f.code === 'exec_timeline_missing' && f.level === 'error'));

  // Undeclared param (error) + unused declared param (warn)
  const paramFindings = lintMotionFragment(
    makeFragment({
      css: '#root { position: absolute; inset: 0; }',
      script: [
        'const tl = gsap.timeline({ paused: true });',
        'const sub = ExecKit.param("undeclaredKey", "Oops");',
        'document.querySelector("#t").textContent = sub;',
        'window.__timelines["$ID"] = tl;',
      ].join('\n'),
    }),
    { paramDefs: DECLARED_DEFS },
  );
  assert.ok(paramFindings.some((f) => f.code === 'exec_param_undeclared' && f.level === 'error'));
  assert.ok(paramFindings.some((f) => f.code === 'exec_param_unused' && f.level === 'warn'));

  // Duration overrun (warn)
  const overrun = lintMotionFragment(
    makeFragment({
      script: [
        'const tl = gsap.timeline({ paused: true });',
        'tl.to("#t", { opacity: 1, duration: 2.5 }, 1.5);',
        'window.__timelines["$ID"] = tl;',
      ].join('\n'),
    }),
    { durationSec: 3.0 },
  );
  assert.ok(overrun.some((f) => f.code === 'exec_duration_overrun' && f.level === 'warn'));

  // Size above budget (error)
  const oversize = lintMotionFragment(makeFragment(), { maxBytes: 64 });
  assert.ok(oversize.some((f) => f.code === 'exec_size' && f.level === 'error'));

  // Host visibility tween on #root (error per rule 6)
  const hostVis = lintMotionFragment(
    makeFragment({
      script: [
        'const tl = gsap.timeline({ paused: true });',
        'tl.to("#root", { autoAlpha: 0, duration: 0.4 }, 0);',
        'window.__timelines["$ID"] = tl;',
      ].join('\n'),
    }),
  );
  assert.ok(hostVis.some((f) => f.level === 'error' && f.code === 'exec_host_visibility'));
});
