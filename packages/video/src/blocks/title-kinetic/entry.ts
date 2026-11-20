import type { BlockDefinition } from '../types.js';

export const TITLE_KINETIC_BLOCK: BlockDefinition = {
  meta: {
    id: 'title-kinetic',
    name: 'Kinetic Title',
    family: 'title',
    blurb: 'Word-staggered kinetic headline with an animated accent bar.',
    defaultMs: 3000,
    minMs: 1200,
    maxMs: 12000,
    aspects: ['16:9', '9:16', '1:1', 'any'],
    scope: 'overlay',
    params: [
      { key: 'text', type: 'text', label: 'Headline', default: 'Move at full speed' },
      { key: 'color', type: 'color', label: 'Text color', default: '#f8fafc' },
      { key: 'accent', type: 'color', label: 'Accent color', default: '#ff5a1f' },
      { key: 'size', type: 'number', label: 'Font size', default: 96, min: 32, max: 180 },
      { key: 'align', type: 'enum', label: 'Alignment', default: 'center', options: ['left', 'center', 'right'] },
      { key: 'stagger', type: 'number', label: 'Word stagger', default: 0.08, min: 0.02, max: 0.3 },
    ],
    assets: [],
    origin: 'exec',
    license: 'original',
    previewPending: false,
  },
  html: `<template>
  <style>
    #root {
      position: absolute;
      inset: 0;
      overflow: hidden;
      font-family: var(--brand-font, Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
    }
    #root *, #root *::before, #root *::after {
      box-sizing: border-box;
    }
    .stage {
      position: absolute;
      inset: 0;
      display: flex;
      flex-direction: column;
      justify-content: center;
      align-items: center;
      padding: 9% 8.5% 10% 8.5%;
    }
    .stage[data-aspect="9:16"] {
      padding: 10% 8.5% 20% 8.5%;
    }
    .accent-bar {
      width: 88px;
      height: 6px;
      border-radius: 999px;
      background: var(--p-accent, var(--brand-accent, #ff5a1f));
      margin-bottom: 24px;
    }
    .headline {
      margin: 0;
      max-width: 100%;
      font-weight: 800;
      line-height: 1.06;
      letter-spacing: -0.03em;
      color: var(--p-color, var(--brand-text, #f8fafc));
      word-break: break-word;
    }
  </style>
  <div id="root" data-composition-id="$ID" data-width="$W" data-height="$H">
    <div id="stage" class="stage" data-aspect="16:9">
      <div id="accent-bar" class="accent-bar"></div>
      <h1 id="headline" class="headline">Move at full speed</h1>
    </div>
  </div>
  <script>
    var tl = gsap.timeline({ paused: true });
    var host = document.getElementById('root');
    var stage = document.getElementById('stage');
    var bar = document.getElementById('accent-bar');
    var headline = document.getElementById('headline');

    var W = Number((host && host.getAttribute('data-width')) || "$W") || 1920;
    var H = Number((host && host.getAttribute('data-height')) || "$H") || 1080;
    var clipDur = Number((host && host.getAttribute('data-duration')) || 3) || 3;
    var isPortrait = H > W;

    var textVal = String(ExecKit.param('text', 'Move at full speed'));
    var colorVal = String(ExecKit.param('color', '#f8fafc'));
    var accentVal = String(ExecKit.param('accent', '#ff5a1f'));
    var sizeVal = Number(ExecKit.param('size', 96)) || 96;
    var alignVal = String(ExecKit.param('align', 'center'));
    var staggerVal = Number(ExecKit.param('stagger', 0.08)) || 0.08;

    if (stage) {
      stage.setAttribute('data-aspect', isPortrait ? '9:16' : W === H ? '1:1' : '16:9');
      stage.setAttribute('data-align', alignVal);
      stage.style.alignItems = alignVal === 'left' ? 'flex-start' : alignVal === 'right' ? 'flex-end' : 'center';
      stage.style.padding = Math.round(H * 0.09) + 'px ' + Math.round(W * 0.085) + 'px ' + Math.round(H * (isPortrait ? 0.2 : 0.1)) + 'px';
    }
    if (bar) {
      bar.style.background = accentVal;
      bar.style.transformOrigin = alignVal === 'left' ? '0% 50%' : alignVal === 'right' ? '100% 50%' : '50% 50%';
    }
    if (headline) {
      headline.textContent = textVal;
      headline.style.color = colorVal;
      headline.style.textAlign = alignVal === 'left' || alignVal === 'right' ? alignVal : 'center';
      var scaleRatio = Math.min(W, H) / 1080;
      var scaledMax = Math.max(28, Math.round(sizeVal * Math.max(0.72, scaleRatio)));
      var safeW = Math.round(W * 0.83);
      var safeH = Math.round(H * (isPortrait ? 0.58 : 0.62));
      ExecKit.fit(headline, { maxWidth: safeW, maxHeight: safeH, min: 26, max: scaledMax });
    }

    var wordEls = ExecKit.words(headline, { mode: 'words' });
    var fromMode = alignVal === 'center' ? 'center' : alignVal === 'right' ? 'end' : 'start';
    var delays = ExecKit.stagger(wordEls.length, staggerVal, fromMode);
    var tweenDur = Math.min(0.45, clipDur * 0.38);
    var maxStart = Math.max(0.05, clipDur - tweenDur - 0.08);

    if (bar) {
      gsap.set(bar, { scaleX: 0, opacity: 0 });
      tl.to(bar, { scaleX: 1, opacity: 1, duration: tweenDur, ease: 'power3.out' }, 0.04);
    }
    for (var i = 0; i < wordEls.length; i += 1) {
      var wEl = wordEls[i];
      var d = Math.min(maxStart, 0.08 + (delays[i] || 0));
      wEl.setAttribute('data-delay', d.toFixed(3));
      gsap.set(wEl, { y: 34, opacity: 0 });
      tl.to(wEl, { y: 0, opacity: 1, duration: tweenDur, ease: 'power3.out' }, d);
    }

    window.__timelines = window.__timelines || {};
    window.__timelines["$ID"] = tl;
  </script>
</template>`,
};
