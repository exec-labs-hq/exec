import type { BlockDefinition } from '../types.js';

export const TITLE_STACK_BLOCK: BlockDefinition = {
  meta: {
    id: 'title-stack',
    name: 'Stacked Title',
    family: 'title',
    blurb: 'Multi-line stacked display headline with masked row reveals and accent highlight.',
    defaultMs: 3500,
    minMs: 1500,
    maxMs: 12000,
    aspects: ['16:9', '9:16', '1:1', 'any'],
    scope: 'overlay',
    params: [
      { key: 'lines', type: 'text', label: 'Lines', default: 'DESIGN FAST\nCUT CLEAN\nSHIP TODAY' },
      { key: 'color', type: 'color', label: 'Text color', default: '#f8fafc' },
      { key: 'accent', type: 'color', label: 'Accent color', default: '#38bdf8' },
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
      justify-content: flex-start;
      padding: 9% 8.5% 10% 8.5%;
    }
    .stage[data-aspect="9:16"] {
      padding: 10% 8.5% 20% 8.5%;
    }
    .stack-frame {
      display: flex;
      align-items: stretch;
      gap: 24px;
      max-width: 100%;
    }
    .stack-rule {
      width: 8px;
      border-radius: 999px;
      background: var(--p-accent, var(--brand-accent, #38bdf8));
      flex-shrink: 0;
    }
    .stack-rows {
      display: flex;
      flex-direction: column;
      gap: 8px;
      max-width: 100%;
    }
    .stack-mask {
      overflow: hidden;
      padding: 2px 0;
    }
    .stack-line {
      margin: 0;
      font-weight: 900;
      line-height: 1.02;
      letter-spacing: -0.035em;
      color: var(--p-color, var(--brand-text, #f8fafc));
    }
  </style>
  <div id="root" data-composition-id="$ID" data-width="$W" data-height="$H">
    <div id="stage" class="stage" data-aspect="16:9">
      <div class="stack-frame">
        <div id="stack-rule" class="stack-rule"></div>
        <div id="stack-rows" class="stack-rows"></div>
      </div>
    </div>
  </div>
  <script>
    var tl = gsap.timeline({ paused: true });
    var host = document.getElementById('root');
    var stage = document.getElementById('stage');
    var rule = document.getElementById('stack-rule');
    var rowsEl = document.getElementById('stack-rows');

    var W = Number((host && host.getAttribute('data-width')) || "$W") || 1920;
    var H = Number((host && host.getAttribute('data-height')) || "$H") || 1080;
    var clipDur = Number((host && host.getAttribute('data-duration')) || 3.5) || 3.5;
    var isPortrait = H > W;

    var rawLines = String(ExecKit.param('lines', 'DESIGN FAST\\nCUT CLEAN\\nSHIP TODAY'));
    var colorVal = String(ExecKit.param('color', '#f8fafc'));
    var accentVal = String(ExecKit.param('accent', '#38bdf8'));

    if (stage) {
      stage.setAttribute('data-aspect', isPortrait ? '9:16' : W === H ? '1:1' : '16:9');
      stage.style.padding = Math.round(H * 0.09) + 'px ' + Math.round(W * 0.085) + 'px ' + Math.round(H * (isPortrait ? 0.2 : 0.1)) + 'px';
    }
    if (rule) {
      rule.style.background = accentVal;
      rule.style.transformOrigin = '50% 0%';
      gsap.set(rule, { scaleY: 0 });
      tl.to(rule, { scaleY: 1, duration: Math.min(0.5, clipDur * 0.35), ease: 'power3.out' }, 0.04);
    }

    var parts = rawLines.split('\\n');
    var cleanLines = [];
    for (var i = 0; i < parts.length; i += 1) {
      var trimmed = parts[i].trim();
      if (trimmed.length > 0 && cleanLines.length < 6) cleanLines.push(trimmed);
    }
    if (cleanLines.length === 0) cleanLines.push('HEADLINE');

    var safeW = Math.round(W * 0.78);
    var rowMaxH = Math.round((H * (isPortrait ? 0.56 : 0.62)) / cleanLines.length);
    var baseMaxFont = Math.min(116, Math.max(36, Math.round(Math.min(W, H) * 0.105)));
    var tweenDur = Math.min(0.48, clipDur * 0.34);

    if (rowsEl) {
      rowsEl.textContent = '';
      for (var r = 0; r < cleanLines.length; r += 1) {
        var mask = document.createElement('div');
        mask.className = 'stack-mask';
        var lineEl = document.createElement('div');
        lineEl.className = 'stack-line';
        lineEl.textContent = cleanLines[r];
        var isLast = r === cleanLines.length - 1;
        lineEl.style.color = isLast ? accentVal : colorVal;
        mask.appendChild(lineEl);
        rowsEl.appendChild(mask);
        ExecKit.fit(lineEl, { maxWidth: safeW, maxHeight: rowMaxH, min: 24, max: baseMaxFont });
        gsap.set(lineEl, { y: 56, opacity: 0 });
        var at = Math.min(clipDur - tweenDur - 0.08, 0.08 + r * 0.1);
        tl.to(lineEl, { y: 0, opacity: 1, duration: tweenDur, ease: 'power3.out' }, Math.max(0.04, at));
      }
    }

    window.__timelines = window.__timelines || {};
    window.__timelines["$ID"] = tl;
  </script>
</template>`,
};
