import type { BlockDefinition } from '../types.js';

export const CARD_PROMPT_BLOCK: BlockDefinition = {
  meta: {
    id: 'card-prompt',
    name: 'Prompt to Result Card',
    family: 'ui',
    blurb: 'A rounded prompt bar types a request, then expands into a white result card with a list.',
    defaultMs: 7000,
    minMs: 3500,
    maxMs: 20000,
    aspects: ['16:9', '9:16', '1:1', 'any'],
    scope: 'overlay',
    params: [
      { key: 'prompt', type: 'text', label: 'Prompt', default: 'Draft a launch plan for next week' },
      { key: 'title', type: 'text', label: 'Result title', default: 'Launch plan' },
      { key: 'lines', type: 'text', label: 'Result lines', default: 'Align product, design and sales\nShip the beta on Tuesday\nShare the update with customers' },
      { key: 'accent', type: 'color', label: 'Accent color', default: '#7c5cff' },
    ],
    assets: [],
    origin: 'exec',
    license: 'original',
    previewPending: false,
  },
  html: `<template>
  <style>
    #root { position: absolute; inset: 0; overflow: hidden;
      font-family: var(--brand-font, Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif); }
    #root *, #root *::before, #root *::after { box-sizing: border-box; }
    .stage { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; }
    .card { position: relative; overflow: hidden; background: #ffffff; color: #1d1636;
      box-shadow: 0 30px 80px rgba(60, 40, 140, 0.22), 0 4px 14px rgba(60, 40, 140, 0.1);
      will-change: height, transform, opacity; }
    .bar { position: absolute; left: 0; right: 0; top: 0; display: flex; align-items: center; }
    .spark { flex: none; border-radius: 50%; background: var(--p-accent, #7c5cff); }
    .typed { white-space: pre; font-weight: 500; letter-spacing: -0.01em; color: #1d1636; }
    .caret { flex: none; width: 2px; background: var(--p-accent, #7c5cff); margin-left: 3px; }
    .result { position: absolute; left: 0; right: 0; }
    .rtitle { margin: 0; font-weight: 700; letter-spacing: -0.02em; color: var(--p-accent, #7c5cff); }
    .rline { display: flex; align-items: center; font-weight: 500; color: #2d2548; }
    .dot { flex: none; border-radius: 50%; background: var(--p-accent, #7c5cff); opacity: 0.85; }
  </style>
  <div id="root" data-composition-id="$ID" data-width="$W" data-height="$H">
    <div id="stage" class="stage" data-aspect="16:9">
      <div id="card" class="card">
        <div id="bar" class="bar"><span id="spark" class="spark"></span><span id="typed" class="typed"></span><span id="caret" class="caret"></span></div>
        <div id="result" class="result"><h2 id="rtitle" class="rtitle"></h2><div id="rlines"></div></div>
      </div>
    </div>
  </div>
  <script>
    var tl = gsap.timeline({ paused: true });
    var host = document.getElementById('root');
    var W = Number((host && host.getAttribute('data-width')) || "$W") || 1920;
    var H = Number((host && host.getAttribute('data-height')) || "$H") || 1080;
    var clipDur = Number((host && host.getAttribute('data-duration')) || 7) || 7;
    var isPortrait = H > W;
    var u = Math.min(W, H) / 1080;

    var promptText = String(ExecKit.param('prompt', 'Draft a launch plan for next week'));
    var titleText = String(ExecKit.param('title', 'Launch plan'));
    var linesText = String(ExecKit.param('lines', 'Align product, design and sales\\nShip the beta on Tuesday\\nShare the update with customers'));
    var accent = String(ExecKit.param('accent', '#7c5cff'));

    var card = document.getElementById('card');
    var bar = document.getElementById('bar');
    var spark = document.getElementById('spark');
    var typed = document.getElementById('typed');
    var caret = document.getElementById('caret');
    var result = document.getElementById('result');
    var rtitle = document.getElementById('rtitle');
    var rlines = document.getElementById('rlines');
    card.style.setProperty('--p-accent', accent);

    var lines = linesText.split('\\n').filter(function (s) { return s.trim().length > 0; }).slice(0, 5);
    var barH = Math.round(112 * u);
    var padX = Math.round(40 * u);
    var cardW = Math.round(isPortrait ? W * 0.86 : Math.min(W * 0.62, 1180 * u));
    var titleSize = Math.round(46 * u);
    var lineSize = Math.round(34 * u);
    var lineH = Math.round(66 * u);
    var cardH = barH + Math.round(34 * u) + Math.round(titleSize * 1.3) + Math.round(22 * u) + lines.length * lineH + Math.round(40 * u);

    card.style.width = cardW + 'px';
    card.style.height = barH + 'px';
    card.style.borderRadius = Math.round(barH / 2) + 'px';
    bar.style.height = barH + 'px';
    bar.style.padding = '0 ' + padX + 'px';
    spark.style.width = spark.style.height = Math.round(26 * u) + 'px';
    spark.style.marginRight = Math.round(22 * u) + 'px';
    typed.style.fontSize = Math.round(36 * u) + 'px';
    caret.style.height = Math.round(42 * u) + 'px';
    result.style.top = (barH + Math.round(10 * u)) + 'px';
    result.style.padding = '0 ' + padX + 'px';
    rtitle.style.fontSize = titleSize + 'px';
    rtitle.style.marginBottom = Math.round(18 * u) + 'px';
    rtitle.textContent = titleText;

    var chars = [];
    for (var i = 0; i < promptText.length; i += 1) {
      var c = document.createElement('span');
      c.textContent = promptText.charAt(i);
      c.style.whiteSpace = 'pre';
      typed.appendChild(c);
      chars.push(c);
    }
    var rowEls = [];
    for (var j = 0; j < lines.length; j += 1) {
      var row = document.createElement('div');
      row.className = 'rline';
      row.style.height = lineH + 'px';
      row.style.fontSize = lineSize + 'px';
      var dot = document.createElement('span');
      dot.className = 'dot';
      dot.style.width = dot.style.height = Math.round(12 * u) + 'px';
      dot.style.marginRight = Math.round(20 * u) + 'px';
      var label = document.createElement('span');
      label.textContent = lines[j];
      row.appendChild(dot);
      row.appendChild(label);
      rlines.appendChild(row);
      rowEls.push(row);
    }

    var typeStart = Math.min(0.5, clipDur * 0.08);
    var typeSpan = Math.min(1.9, Math.max(0.6, clipDur * 0.26));
    var step = typeSpan / Math.max(1, chars.length);
    var morphAt = typeStart + typeSpan + Math.min(0.5, clipDur * 0.07);
    var morphDur = Math.min(0.7, clipDur * 0.1);

    gsap.set(card, { y: Math.round(40 * u), opacity: 0 });
    gsap.set(chars, { display: 'none' });
    gsap.set(rtitle, { opacity: 0, y: Math.round(16 * u) });
    gsap.set(rowEls, { opacity: 0, x: Math.round(-18 * u) });

    tl.to(card, { y: 0, opacity: 1, duration: 0.5, ease: 'power3.out' }, 0.05);
    for (var k = 0; k < chars.length; k += 1) {
      tl.set(chars[k], { display: 'inline' }, typeStart + k * step);
    }
    tl.to(caret, { opacity: 0, duration: 0.2, ease: 'power1.out' }, morphAt - 0.1);
    tl.to(card, { height: cardH, borderRadius: Math.round(34 * u), duration: morphDur, ease: 'power3.inOut' }, morphAt);
    tl.to(rtitle, { opacity: 1, y: 0, duration: 0.4, ease: 'power3.out' }, morphAt + morphDur * 0.6);
    for (var m = 0; m < rowEls.length; m += 1) {
      tl.to(rowEls[m], { opacity: 1, x: 0, duration: 0.4, ease: 'power3.out' }, morphAt + morphDur * 0.6 + 0.2 + m * 0.2);
    }

    window.__timelines = window.__timelines || {};
    window.__timelines["$ID"] = tl;
  </script>
</template>`,
};
