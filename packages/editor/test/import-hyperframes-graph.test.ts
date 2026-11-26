import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  analyzeHyperframesProject,
  convertHyperframesMotion,
  parseHyperframesEntry,
  sanitizeMotionHtml,
} from '../src/motion/index.js';

function makeFiles(map: Record<string, string>) {
  return async (relPath: string) => (Object.hasOwn(map, relPath) ? map[relPath] : undefined);
}

function makeScene(id: string, opts: { dur?: number; body?: string; style?: string; script?: string; vars?: string } = {}): string {
  const dur = opts.dur ?? 5;
  const varsAttr = opts.vars ? ` data-composition-variables='${opts.vars}'` : '';
  return `<!doctype html><html${varsAttr}><head><style>
    @font-face { font-family: 'Inter'; src: url('assets/fonts/Inter-400.woff2') format('woff2'); }
    #stage { position: absolute; inset: 0; font-family: 'Inter'; }
    ${opts.style ?? ''}
  </style></head><body>
    <div id="stage" data-composition-id="${id}" data-width="1280" data-height="720" data-fps="30" data-duration="${dur}">
      ${opts.body ?? '<h1 data-var-text="headline">Hello</h1>'}
    </div>
    <script>
      const tl = gsap.timeline({ paused: true });
      ${opts.script ?? 'tl.to("#stage", { opacity: 1, duration: 1 }, 0);'}
      window.__timelines['${id}'] = tl;
    </script>
  </body></html>`;
}

test('single-scene self-contained and single-mount wrapper with managed fonts and backward compat', async () => {
  const vars = JSON.stringify([{ id: 'headline', type: 'string', default: 'Launch' }]);
  const selfContained = makeScene('solo', { dur: 4, vars });
  const soloRes = await analyzeHyperframesProject({ readFile: makeFiles({ 'index.html': selfContained }) });
  assert.equal(soloRes.ok, true);
  assert.equal(soloRes.placements.length, 1);
  assert.equal(soloRes.placements[0]!.sourcePath, 'index.html');
  assert.equal(soloRes.placements[0]!.sharedSource, false);
  const def = soloRes.definitions['index.html']!;
  assert.equal(def.fonts.__font_0, 'assets/fonts/Inter-400.woff2');
  assert.ok(def.html.includes('url("__EXEC_ASSET___font_0__")'));
  assert.equal(sanitizeMotionHtml(def.html).ok, true);

  const wrapperHtml = `<!doctype html><html data-composition-variables='${vars}'><head><style>body { background: #10141c; }</style></head><body>
    <div data-composition-id="root" data-width="1280" data-height="720" data-fps="30" data-duration="4">
      <div class="clip" data-composition-id="solo" data-composition-src="scenes/solo.html" data-start="0" data-duration="4"></div>
    </div>
    <script>window.__timelines['root'] = gsap.timeline({ paused: true });</script>
  </body></html>`;
  const legacyEntry = parseHyperframesEntry(wrapperHtml.replace(/<style>[\s\S]*?<\/style>/, ''));
  assert.equal(legacyEntry?.sourcePath, 'scenes/solo.html');
  const wrapRes = await analyzeHyperframesProject({
    readFile: makeFiles({ 'index.html': wrapperHtml, 'scenes/solo.html': makeScene('solo', { dur: 4 }) }),
  });
  assert.equal(wrapRes.ok, true);
  assert.equal(wrapRes.rootBackground, '#10141c');
  assert.equal(wrapRes.placements.length, 1);
  assert.equal(wrapRes.definitions['scenes/solo.html']!.paramDefs.map((p) => p.key).includes('headline'), true);
});

test('multi-composition project deduplicates shared sources, overlapping tracks, and per-placement overrides', async () => {
  const vars = JSON.stringify([
    { id: 'headline', type: 'string', default: 'Default' },
    { id: 'accent', type: 'color', default: '#3366ff' },
    { id: 'unused', type: 'color', default: '#ff0000' },
  ]);
  const indexHtml = `<!doctype html><html data-composition-variables='${vars}'><body>
    <div data-composition-id="deck" data-width="1280" data-height="720" data-fps="30" data-duration="12">
      <div id="p-intro" data-composition-src="scenes/intro.html" data-start="0" data-duration="4" data-track-index="0"></div>
      <div id="p-card-a" data-composition-src="scenes/card.html" data-start="3" data-duration="5" data-playback-start="1.5" data-track-index="1" data-variable-values='{"headline":"Card A","unused":"#111"}'></div>
      <div id="p-card-b" data-composition-src="scenes/card.html" data-start="7" data-duration="4" data-playback-start="2" data-track-index="0" data-variable-values='{"headline":"Card B","accent":"#00cc88"}'></div>
      <div id="p-outro" data-composition-src="scenes/outro.html" data-start="8" data-duration="4" data-track-index="1"></div>
    </div>
    <script>window.__timelines['deck'] = gsap.timeline({ paused: true }).to({ t: 0 }, { t: 12, duration: 12, ease: 'none' });</script>
  </body></html>`;
  const files = {
    'index.html': indexHtml,
    'scenes/intro.html': makeScene('intro', { dur: 4 }),
    'scenes/card.html': makeScene('card', {
      dur: 8,
      body: '<h1 data-var-text="headline" data-var-color="accent">Card</h1>',
      style: '.bar { color: var(--unused); }',
    }),
    'scenes/outro.html': makeScene('outro', { dur: 4, style: '.end { color: var(--p-accent); }' }),
  };
  const res = await analyzeHyperframesProject({ readFile: makeFiles(files) });
  assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
  assert.equal(Object.keys(res.definitions).length, 3);
  assert.equal(res.placements.length, 4);
  assert.equal(res.placements[0]!.sharedSource, false);
  assert.equal(res.placements[1]!.sharedSource, true);
  assert.equal(res.placements[2]!.sharedSource, true);
  assert.equal(res.placements[3]!.sharedSource, false);
  assert.equal(res.placements[1]!.sourceInSeconds, 1.5);
  assert.equal(res.placements[1]!.trackIndex, 1);
  assert.deepEqual(res.placements[1]!.variableOverrides, { headline: 'Card A' });
  assert.deepEqual(res.placements[2]!.variableOverrides, { headline: 'Card B', accent: '#00cc88' });
  assert.equal(Object.keys(res.sourcesRead).length, 4);
});

test('glean-shaped project: split placements, root watermark overlay, soundtrack, 15 beats, 5 bound + 1 unbound var', async () => {
  const rootVars = JSON.stringify([
    { id: 'company', type: 'string', default: 'Acme' },
    { id: 'tagline', type: 'string', default: 'Work AI' },
    { id: 'cta', type: 'string', default: 'Get started' },
    { id: 'metric', type: 'number', default: 42 },
    { id: 'accent', type: 'color', default: '#4f46e5' },
    { id: 'brand', type: 'color', default: '#3129ff' },
  ]);
  const beatsMarkup = Array.from({ length: 15 }, (_, i) => {
    const start = +(i * 4).toFixed(3);
    const dur = i === 14 ? 5 : 4;
    const idAttr = i === 0 ? 'id=opening-ribbon' : `id="beat-${String(i + 1).padStart(2, '0')}"`;
    return `<section ${idAttr} class="clip scene" data-hf-id="hf-${i + 1}" data-start="${start}" data-duration="${dur}" data-track-index="0"${i > 0 ? ' data-hidden' : ''}>
      <img src="assets/photos/avatar-${String(i + 1).padStart(2, '0')}.jpg" alt="a">
    </section>`;
  }).join('\n');
  const childHtml = `<!doctype html><html><head><style>
    @font-face { font-family: 'Inter'; src: url('assets/fonts/Inter-400.woff2') format('woff2'); }
    :root { --brand: #3129ff; }
    .badge { color: var(--brand); border-color: var(--p-accent); }
  </style></head><body>
    <div id="film" data-composition-id="glean-film" data-width="1920" data-height="1080" data-fps="30" data-duration="61">
      <h1 data-var-text="company">Acme</h1>
      <p id="tag"></p><span id="cta"></span>
      ${beatsMarkup}
    </div>
    <script>
      const settings = window.__hyperframes?.getVariables?.() || {};
      const { cta } = settings;
      document.getElementById('tag').textContent = settings.tagline || '';
      document.getElementById('cta').textContent = cta + ' ' + settings['metric'];
      const scenes = document.querySelectorAll('.scene');
      const tl = gsap.timeline({ paused: true });
      scenes.forEach((s) => { const st = Number(s.dataset.start || s.getAttribute('data-start')); const d = Number(s.dataset.duration || s.getAttribute("data-duration")); tl.to(s, { opacity: 1, duration: d }, st); });
      window.addEventListener('hf-seek', (e) => { window.renderAt && window.renderAt(e.detail.time); });
      window.renderAt = function(t) { tl.seek(t); };
      window.__timelines['glean-film'] = tl;
    </script>
  </body></html>`;
  const indexHtml = `<!doctype html><html data-composition-variables='${rootVars}'><head><title>Glean Film</title><style>
    html, body { margin: 0; background: #0b0d14; }
    #exec-watermark { position: absolute; right: 64px; bottom: 36px; font-size: 16px; color: rgba(255,255,255,0.65); }
  </style></head><body>
    <div data-composition-id="glean-root" data-width="1920" data-height="1080" data-fps="30" data-duration="61">
      <div id="part-intro" class="clip" data-composition-src="compositions/film.html" data-start="0" data-duration="3.913" data-track-index="0"></div>
      <div id="part-main" class="clip" data-composition-src="compositions/film.html" data-start="3.913" data-duration="57.087" data-playback-start="3.913" data-track-index="0"></div>
      <div id="exec-watermark" class="clip" data-start="0" data-duration="61" data-track-index="2">Made with Exec</div>
      <audio src="assets/score.mp3" data-start="0" data-duration="61" data-volume="0.8" data-track-index="0"></audio>
    </div>
    <script>window.__timelines['glean-root'] = gsap.timeline({paused:true}).to({t:0},{t:61,duration:61,ease:'none'});</script>
  </body></html>`;

  const res = await analyzeHyperframesProject({
    readFile: makeFiles({ 'index.html': indexHtml, 'compositions/film.html': childHtml }),
  });
  assert.equal(res.ok, true, JSON.stringify(res.diagnostics));
  assert.equal(res.rootBackground, '#0b0d14');
  assert.equal(res.soundtracks.length, 1);
  assert.equal(res.soundtracks[0]!.path, 'assets/score.mp3');
  assert.equal(res.placements.length, 3);
  const [p1, p2, wm] = res.placements;
  assert.equal(p1!.startSeconds, 0);
  assert.equal(p1!.durationSeconds, 3.913);
  assert.equal(p1!.sharedSource, true);
  assert.equal(p2!.startSeconds, 3.913);
  assert.equal(p2!.sourceInSeconds, 3.913);
  assert.equal(p2!.sharedSource, true);
  assert.equal(wm!.kind, 'root_overlay');
  assert.equal(wm!.scope, 'overlay');

  const filmDef = res.definitions['compositions/film.html']!;
  assert.equal(filmDef.beats.length, 15);
  assert.equal(filmDef.beats[0]!.id, 'opening-ribbon');
  assert.equal(filmDef.beats[0]!.startMs, 0);
  assert.equal(filmDef.beats[1]!.startMs, 4000);
  assert.ok(filmDef.html.includes('data-exec-beat-start="0"'));
  assert.ok(!filmDef.html.includes('class="clip scene"'));
  assert.ok(filmDef.html.includes('class="scene"'));
  assert.ok(filmDef.html.includes('dataset.execBeatStart'));
  assert.ok(filmDef.html.includes("getAttribute('data-exec-beat-start')"));
  assert.ok(filmDef.html.includes('getAttribute("data-exec-beat-duration")'));
  assert.equal(filmDef.fonts.__font_0, 'assets/fonts/Inter-400.woff2');
  assert.ok(filmDef.html.includes('url("__EXEC_ASSET___font_0__")'));

  const nonImageParams = filmDef.paramDefs.filter((p) => p.type !== 'image').map((p) => p.key).sort();
  assert.deepEqual(nonImageParams, ['accent', 'company', 'cta', 'metric', 'tagline']);
  assert.deepEqual(filmDef.unboundVariables, [{ key: 'brand', label: 'Brand', type: 'color', reason: 'unbound' }]);
  assert.equal(sanitizeMotionHtml(filmDef.html).ok, true);

  const wmDef = res.definitions['index.html#exec-watermark']!;
  assert.ok(wmDef.html.includes('#exec-watermark'));
  assert.ok(wmDef.html.includes('right: 64px'));
  assert.ok(!wmDef.html.includes('#0b0d14'));
  assert.ok(!wmDef.html.includes('data-start='));
  assert.equal(sanitizeMotionHtml(wmDef.html).ok, true);

  // Backward compatibility check: allowTimedBeats: false rejects timed beats.
  assert.throws(() => convertHyperframesMotion(childHtml, { allowTimedBeats: false }), /Timed child elements/);
});

test('error diagnostics: missing file, path traversal, cycle, nested composition, playback rate, video, duplicate IDs', async () => {
  const wrap = (inner: string) =>
    `<!doctype html><html><body><div data-composition-id="root" data-width="1280" data-height="720" data-fps="30" data-duration="10">${inner}</div></body></html>`;

  const missing = await analyzeHyperframesProject({
    readFile: makeFiles({ 'index.html': wrap('<div data-composition-src="scenes/nope.html" data-start="0" data-duration="5"></div>') }),
  });
  assert.equal(missing.ok, false);
  assert.ok(missing.diagnostics.some((d) => d.code === 'missing_file' && d.relativePath === 'scenes/nope.html'));

  const escape = await analyzeHyperframesProject({
    readFile: makeFiles({ 'index.html': wrap('<div data-composition-src="../secret.html" data-start="0" data-duration="5"></div>') }),
  });
  assert.equal(escape.ok, false);
  assert.ok(escape.diagnostics.some((d) => d.code === 'path_escape' && d.relativePath === '../secret.html'));

  const cycle = await analyzeHyperframesProject({
    readFile: makeFiles({
      'index.html': wrap('<div data-composition-src="a.html" data-start="0" data-duration="5"></div>'),
      'a.html': '<div data-composition-id="a" data-width="1280" data-height="720" data-duration="5"><div data-composition-src="b.html"></div></div>',
      'b.html': '<div data-composition-id="b" data-width="1280" data-height="720" data-duration="5"><div data-composition-src="a.html"></div></div>',
    }),
  });
  assert.equal(cycle.ok, false);
  assert.ok(cycle.diagnostics.some((d) => d.code === 'nested_composition'));
  const cycleDiag = cycle.diagnostics.find((d) => d.code === 'cycle');
  assert.ok(cycleDiag && cycleDiag.message.includes('a.html') && cycleDiag.message.includes('b.html'));

  const rateAndVideo = await analyzeHyperframesProject({
    readFile: makeFiles({
      'index.html': wrap(`
        <div id="dup" data-composition-src="scenes/ok.html" data-start="0" data-duration="5" data-playback-rate="1.5"></div>
        <div id="dup" data-composition-src="scenes/vid.html" data-start="5" data-duration="5"></div>
        <video src="assets/clip.mp4"></video>
      `),
      'scenes/ok.html': makeScene('ok', { dur: 5 }),
      'scenes/vid.html': '<div data-composition-id="vid" data-width="1280" data-height="720" data-duration="5"><video src="a.mp4"></video></div>',
    }),
  });
  assert.equal(rateAndVideo.ok, false);
  const codes = new Set(rateAndVideo.diagnostics.map((d) => d.code));
  assert.ok(codes.has('playback_rate'));
  assert.ok(codes.has('embedded_media'));
  assert.ok(codes.has('duplicate_id'));
});
