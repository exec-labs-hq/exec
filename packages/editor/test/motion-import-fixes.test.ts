import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { parseHTML } from 'linkedom';
import { analyzeHyperframesProject, buildExecKitSource } from '../src/motion/index.js';
import { validateHyperframesControls } from '../src/motion/import-hyperframes-controls.js';
import { scopeCssToComposition } from '../src/compile/css-scoping.js';
import { buildBaseCss } from '../src/compile/render-document.js';
import { isCssColor, quantizeRangeToFrames, validate, type Timeline } from '../src/index.js';

const files = (m: Record<string, string>) => async (p: string) => (Object.hasOwn(m, p) ? m[p] : undefined);
const scene = (id: string, dur: number, vars = '') => `<!doctype html><html${vars ? ` data-composition-variables='${vars}'` : ''}><body>
  <div id="stage" data-composition-id="${id}" data-width="1280" data-height="720" data-fps="30" data-duration="${dur}"><h1 data-var-text="headline">Hi</h1></div>
  <script>const tl = gsap.timeline({ paused: true }); tl.to("#stage", { opacity: 1, duration: 1 }, 0); window.__timelines['${id}'] = tl;</script></body></html>`;
const wrap = (mounts: string, dur = 8) => `<!doctype html><html><head><style>body { background: #10141c; }</style></head><body>
  <div data-composition-id="root" data-width="1280" data-height="720" data-fps="30" data-duration="${dur}">${mounts}</div>
  <script>window.__timelines['root'] = gsap.timeline({ paused: true });</script></body></html>`;

test('REV-021 collapsed sub-frame ranges report zero duration and never share a frame', () => {
  const a = quantizeRangeToFrames(0, 0.01, 30), b = quantizeRangeToFrames(0.01, 1, 30);
  assert.equal(a.durF, 0);
  assert.equal(a.startF + a.durF, a.endF);
  assert.ok(b.startF >= a.endF);
});

test('REV-022/026/029 graph: source window end, overlay/soundtrack caps, legacy mount defaults', async () => {
  const vars = JSON.stringify([{ id: 'headline', type: 'string', default: 'Base' }]);
  const mk = (extra: string) => analyzeHyperframesProject({
    readFile: files({ 'index.html': wrap(extra), 'scenes/a.html': scene('a', 4, vars) }), limits: { maxPlacements: 2 },
  });
  const fit = await mk('<div data-composition-src="scenes/a.html" data-start="0" data-duration="2" data-playback-start="2"></div>');
  assert.equal(fit.ok, true);
  const over = await mk('<div data-composition-src="scenes/a.html" data-start="0" data-duration="3" data-playback-start="3"></div>');
  assert.ok(over.diagnostics.some((d) => d.code === 'invalid_timing' && /past source duration/.test(d.message)));
  const overlays = await mk('<div data-composition-src="scenes/a.html" data-start="0" data-duration="2"></div><div id="o1" data-start="0" data-duration="1">x</div><div id="o2" data-start="0" data-duration="1">y</div><div id="o3" data-start="0" data-duration="1">z</div>');
  assert.ok(overlays.diagnostics.some((d) => d.code === 'size_limit'));
  const audio = await mk('<div data-composition-src="scenes/a.html" data-start="0" data-duration="2"></div><audio src="a.wav" data-start="0"></audio><audio src="b.wav" data-start="0"></audio><audio src="c.wav" data-start="0"></audio>');
  assert.ok(audio.diagnostics.some((d) => d.code === 'size_limit'));
  const legacy = await analyzeHyperframesProject({ readFile: files({
    'index.html': wrap(`<div id="m1" data-composition-src="scenes/a.html" data-start="0" data-duration="3" data-composition-variables='{"headline":"One"}'></div>
      <div id="m2" data-composition-src="scenes/a.html" data-start="3" data-duration="3" data-composition-variables='[{"id":"headline","default":"Two"}]'></div>`),
    'scenes/a.html': scene('a', 4, vars),
  }) });
  assert.deepEqual(legacy.placements.map((p) => p.variableOverrides.headline), ['One', 'Two']);
  assert.equal(legacy.rootBackground, '#10141c');
});

test('REV-035 string literals are not variable reads, real lookups are', () => {
  const { document } = parseHTML('<div id="r"></div>');
  const defs = ['headline', 'real'].map((key) => ({ key, type: 'text' as const, label: key, default: 'x' }));
  const run = (script: string) => validateHyperframesControls({
    root: document.getElementById('r') as never, defs, styles: [], inlineStyles: [], slotKeys: [], script,
  }).boundDefs.map((d) => d.key);
  assert.deepEqual(run(`el.textContent = "ExecKit.param('headline')"; const n = \`\${ExecKit.param('real', '')}\`; foo(getVariables()).headline;`), ['real']);
  assert.deepEqual(run(`const v = getVariables(); use(v.headline); x = "const q = getVariables(); q.real";`), ['headline']);
});

test('REV-007 universal selectors and keyframes stay inside the scene', () => {
  const a = scopeCssToComposition('* { margin: 0 } @keyframes pulse { to { opacity: 0 } } .x { animation: pulse 1s infinite }', 'a');
  const b = scopeCssToComposition('@keyframes pulse { to { opacity: 1 } } @media (min-width:1px) { @keyframes spin { to { opacity: 0 } } .y { animation-name: pulse, spin } }', 'b');
  assert.match(a, /\[data-composition-id="a"\], \[data-composition-id="a"\] \* \{/);
  assert.ok(a.includes('@keyframes a--pulse') && a.includes('animation: a--pulse 1s'));
  assert.ok(b.includes('@keyframes b--pulse') && b.includes('animation-name: b--pulse'));
  assert.ok(b.includes('@keyframes b--spin') && b.includes('animation-name: b--pulse, b--spin'));
  assert.ok(!/@keyframes pulse/.test(a + b));
});

test('REV-034 settings.background accepts only plain CSS colors and reaches base CSS', () => {
  for (const ok of ['#10141c', '#fff', 'rgba(0, 0, 0, 0.5)', 'hsl(210 40% 10%)', 'navy', 'transparent']) assert.equal(isCssColor(ok), true, ok);
  for (const bad of ['red; } body { x: y', 'url(x)', 'rgb(1,2,var(--x))', 'inherit', '', 'expression(1)', 5]) assert.equal(isCssColor(bad), false, String(bad));
  assert.match(buildBaseCss(1280, 720, 'capture', '#10141c'), /#root \{[^}]*background: #10141c/);
  assert.match(buildBaseCss(1280, 720, 'capture'), /background: transparent/);
  assert.match(buildBaseCss(1280, 720, 'player', 'bad; x'), /background: #000/);
  const tl: Timeline = { settings: { width: 1280, height: 720, fps: 30, background: 'x;y' }, tracks: [], clips: [] };
  assert.ok(validate(tl).some((v) => /background/.test(v.message)));
});

test('REV-006 renderAt-only hook advances on seek, hf-seek listeners take precedence', () => {
  const { document } = parseHTML('<html><body><div id="c1" data-composition-id="c1" data-start="1" data-duration="5"></div><div id="c2" data-composition-id="c2" data-start="0" data-duration="5"></div></body></html>');
  const handlers: Array<(e: unknown) => void> = [];
  const window: Record<string, unknown> = { document, addEventListener: (t: string, f: (e: unknown) => void) => { if (t === 'hf-seek') handlers.push(f); } };
  window.window = window; window.globalThis = window;
  vm.runInNewContext(buildExecKitSource(), window as vm.Context);
  const kit = (window as unknown as { ExecKit: { _scope: (id: string) => { window: Record<string, unknown> } } }).ExecKit;
  const calls: string[] = [];
  kit._scope('c1').window.renderAt = (t: number) => calls.push(`r1:${t}`);
  const s2 = kit._scope('c2').window as { renderAt: unknown; addEventListener: (t: string, f: (e: { detail: { time: number } }) => void) => void };
  s2.renderAt = () => calls.push('r2');
  s2.addEventListener('hf-seek', (e) => calls.push(`l2:${e.detail.time}`));
  assert.equal(handlers.length, 1);
  for (const time of [3, 1.5, 4, 0]) handlers[0]!({ detail: { time } });
  assert.deepEqual(calls, ['l2:3', 'r1:2', 'l2:1.5', 'r1:0.5', 'l2:4', 'r1:3', 'l2:0', 'r1:0']);
});
