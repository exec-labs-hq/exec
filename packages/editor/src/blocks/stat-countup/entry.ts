import type { BlockDefinition } from '../types.js';

export const STAT_COUNTUP_BLOCK: BlockDefinition = {
  meta: {
    id: 'stat-countup',
    name: 'Stat Count-Up',
    family: 'data',
    blurb: 'Animated metric count-up with precision SVG progress arc and caption.',
    defaultMs: 3000,
    minMs: 1200,
    maxMs: 12000,
    aspects: ['16:9', '9:16', '1:1', 'any'],
    scope: 'overlay',
    params: [
      { key: 'value', type: 'number', label: 'Target value', default: 98.4, min: -1000000000, max: 1000000000 },
      { key: 'prefix', type: 'text', label: 'Prefix', default: '' },
      { key: 'suffix', type: 'text', label: 'Suffix', default: '%' },
      { key: 'label', type: 'text', label: 'Label', default: 'On-time delivery rate' },
      { key: 'decimals', type: 'number', label: 'Decimals', default: 1, min: 0, max: 4 },
      { key: 'color', type: 'color', label: 'Accent color', default: '#22c55e' },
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
      align-items: center;
      justify-content: center;
      padding: 9% 8.5% 10% 8.5%;
    }
    .stage[data-aspect="9:16"] {
      padding: 10% 8.5% 20% 8.5%;
    }
    .stat-card {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 16px;
      padding: 40px 56px;
      max-width: 100%;
      border-radius: 24px;
      background: #0b1120;
      border: 1px solid #1e293b;
      box-shadow: 0 24px 60px rgba(2, 6, 23, 0.5);
      text-align: center;
    }
    .stat-num {
      margin: 0;
      font-weight: 800;
      line-height: 1;
      letter-spacing: -0.04em;
      font-variant-numeric: tabular-nums;
      color: var(--p-color, var(--brand-accent, #22c55e));
    }
    .stat-label {
      margin: 0;
      font-weight: 500;
      line-height: 1.3;
      color: #cbd5e1;
      max-width: 100%;
    }
  </style>
  <div id="root" data-composition-id="$ID" data-width="$W" data-height="$H">
    <div id="stage" class="stage" data-aspect="16:9">
      <div id="stat-card" class="stat-card">
        <svg width="96" height="28" viewBox="0 0 96 28" fill="none">
          <path d="M8 22C26 6 70 6 88 22" stroke="#1e293b" stroke-width="5" stroke-linecap="round"/>
          <path id="stat-arc" d="M8 22C26 6 70 6 88 22" data-length="92" stroke="#22c55e" stroke-width="5" stroke-linecap="round"/>
        </svg>
        <div id="stat-num" class="stat-num">0</div>
        <div id="stat-label" class="stat-label">On-time delivery rate</div>
      </div>
    </div>
  </div>
  <script>
    var tl = gsap.timeline({ paused: true });
    var host = document.getElementById('root');
    var stage = document.getElementById('stage');
    var card = document.getElementById('stat-card');
    var arc = document.getElementById('stat-arc');
    var numEl = document.getElementById('stat-num');
    var labelEl = document.getElementById('stat-label');

    var W = Number((host && host.getAttribute('data-width')) || "$W") || 1920;
    var H = Number((host && host.getAttribute('data-height')) || "$H") || 1080;
    var clipDur = Number((host && host.getAttribute('data-duration')) || 3) || 3;
    var isPortrait = H > W;

    var val = Number(ExecKit.param('value', 98.4));
    if (!isFinite(val)) val = 0;
    var prefixVal = String(ExecKit.param('prefix', ''));
    var suffixVal = String(ExecKit.param('suffix', '%'));
    var labelVal = String(ExecKit.param('label', 'On-time delivery rate'));
    var decVal = Math.max(0, Math.min(4, Math.floor(Number(ExecKit.param('decimals', 1)) || 0)));
    var colorVal = String(ExecKit.param('color', '#22c55e'));

    if (stage) {
      stage.setAttribute('data-aspect', isPortrait ? '9:16' : W === H ? '1:1' : '16:9');
      stage.style.padding = Math.round(H * 0.09) + 'px ' + Math.round(W * 0.085) + 'px ' + Math.round(H * (isPortrait ? 0.2 : 0.1)) + 'px';
    }
    var scale = Math.max(0.75, Math.min(W, H) / 1080);
    if (arc) {
      arc.setAttribute('stroke', colorVal);
    }
    if (numEl) {
      numEl.style.color = colorVal;
      numEl.textContent = prefixVal + val.toFixed(decVal) + suffixVal;
      ExecKit.fit(numEl, { maxWidth: Math.round(W * 0.72), maxHeight: 160, min: 40, max: Math.round(128 * scale) });
    }
    if (labelEl) {
      labelEl.textContent = labelVal;
      labelEl.style.fontSize = Math.max(18, Math.round(28 * scale)) + 'px';
    }

    var inDur = Math.min(0.45, clipDur * 0.3);
    var countDur = Math.max(0.4, Math.min(1.3, clipDur * 0.58));
    if (card) {
      gsap.set(card, { y: 28, opacity: 0 });
      tl.to(card, { y: 0, opacity: 1, duration: inDur, ease: 'power3.out' }, 0.04);
    }
    ExecKit.draw(tl, arc, { at: 0.08, dur: Math.min(0.8, countDur), ease: 'power2.out' });
    ExecKit.countUp(tl, numEl, {
      from: 0,
      to: val,
      at: 0.08,
      dur: countDur,
      decimals: decVal,
      prefix: prefixVal,
      suffix: suffixVal,
      ease: 'power3.out'
    });

    window.__timelines = window.__timelines || {};
    window.__timelines["$ID"] = tl;
  </script>
</template>`,
};
