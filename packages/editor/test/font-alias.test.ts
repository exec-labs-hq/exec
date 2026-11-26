import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderMotionClip } from '../src/compile/index.js';
import { convertHyperframesMotion } from '../src/motion/index.js';
import { analyzeHyperframesProject } from '../src/motion/index.js';
import { makeMotionClip } from './compile/fixtures.js';

const scene = (id: string, file: string, extra = '', script = '') => `<!doctype html><html><head><style>
  @font-face { font-family: 'Inter'; src: url('${file}') format('woff2'); }
  @media (min-width: 1px) { .big { font: 700 24px/1.2 "Inter", sans-serif; } }
  #stage { font-family: Inter, sans-serif; animation: pop 1s; } @keyframes pop { to { opacity: 1 } }
  ${extra}</style></head><body>
  <div id="stage" data-composition-id="${id}" data-width="1280" data-height="720" data-fps="30" data-duration="4">
    <p class="big" style="font-family:'Inter'">Hi</p><p style="font-family: Georgia">Plain</p></div>
  <script>const tl = gsap.timeline({ paused: true }); tl.to("#stage", { opacity: 1, duration: 1 }, 0); ${script} window.__timelines['${id}'] = tl;</script></body></html>`;

function render(id: string, file: string, hash: string) {
  const imported = convertHyperframesMotion(scene(id, file));
  const clip = makeMotionClip({ id, assets: { __font_0: { hash, ext: 'woff2' } } });
  const out = renderMotionClip({ clip, startSec: 0, durSec: 4, mediaStartSec: 0, trackIndex: 0, width: 1280, height: 720, fragmentHtml: imported.html, resolveMedia: (s) => `media/${s.hash}.${s.ext}` });
  return out;
}

test('REV-007 same family name in two files gets distinct per-composition aliases everywhere', () => {
  const a = render('sa', 'fonts/a.woff2', 'a'.repeat(40)), b = render('sb', 'fonts/b.woff2', 'b'.repeat(40));
  const css = (r: typeof a) => r.scopedCss.join('\n');
  assert.match(css(a), /@font-face\s*\{\s*font-family: m_sa--inter;[^}]*media\/a{40}\.woff2/i);
  assert.match(css(b), /@font-face\s*\{\s*font-family: m_sb--inter;[^}]*media\/b{40}\.woff2/i);
  for (const [r, ns] of [[a, 'm_sa'], [b, 'm_sb']] as const) {
    assert.ok(!/\bInter\b/.test(css(r) + r.html), `${ns} must not keep the global family name`);
    assert.ok(css(r).includes(`font-family: ${ns}--inter, sans-serif`), 'font-family list');
    assert.ok(css(r).includes(`font: 700 24px/1.2 ${ns}--inter, sans-serif`) || css(r).includes(`font: 700 24px/1.2 ${ns}--inter,sans-serif`), 'font shorthand inside @media');
    assert.ok(r.html.includes(`style="font-family:${ns}--inter"`) || r.html.includes(`font-family:${ns}--inter`), 'inline style');
    assert.ok(r.html.includes('Georgia'), 'unmanaged families stay untouched');
    assert.ok(css(r).includes(`@keyframes ${ns}--pop`) && css(r).includes(`animation: ${ns}--pop`), 'keyframes stay namespaced inside nesting');
  }
});

test('REV-007 unsupported font patterns fail preflight with a typed diagnostic', async () => {
  for (const [extra, script] of [
    [':root { --brand: "Inter"; }', ''],
    ['', 'document.querySelector("p").style.fontFamily = "Inter";'],
    ['', 'const c = document.createElement("canvas").getContext("2d"); c.font = "20px Inter";'],
    ['@font-face { font-family: Inter; src: local("Inter"); }', ''],
  ] as const) {
    const res = await analyzeHyperframesProject({ readFile: async (p) => (p === 'index.html' ? scene('s', 'fonts/a.woff2', extra, script) : undefined) });
    assert.equal(res.ok, false);
    assert.ok(res.diagnostics.some((d) => d.code === 'unsupported_font'), `${extra}${script}`);
  }
  const ok = await analyzeHyperframesProject({ readFile: async (p) => (p === 'index.html' ? scene('s', 'fonts/a.woff2') : undefined) });
  assert.equal(ok.ok, true);
});
