import type { BlockDefinition } from '../types.js';

export const CALLOUT_RING_BLOCK: BlockDefinition = {
  meta: {
    id: 'callout-ring',
    name: 'Callout Ring',
    family: 'ui',
    blurb: 'Precision SVG focus ring and callout label highlighting a region on screen.',
    defaultMs: 3000,
    minMs: 1000,
    maxMs: 12000,
    aspects: ['16:9', '9:16', '1:1', 'any'],
    scope: 'overlay',
    params: [
      { key: 'x', type: 'number', label: 'Center X (%)', default: 50, min: 0, max: 3840 },
      { key: 'y', type: 'number', label: 'Center Y (%)', default: 48, min: 0, max: 3840 },
      { key: 'w', type: 'number', label: 'Width (%)', default: 28, min: 4, max: 3840 },
      { key: 'h', type: 'number', label: 'Height (%)', default: 16, min: 4, max: 3840 },
      { key: 'label', type: 'text', label: 'Callout label', default: 'Key workflow action' },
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
    }
    .callout-box {
      position: absolute;
    }
    .callout-svg {
      width: 100%;
      height: 100%;
      overflow: visible;
    }
    .callout-pill {
      position: absolute;
      padding: 10px 20px;
      border-radius: 999px;
      background: #0f172a;
      border: 2px solid var(--brand-accent, var(--brand-primary, #ff5a1f));
      color: #f8fafc;
      font-weight: 700;
      white-space: nowrap;
      max-width: 82%;
      overflow: hidden;
      text-overflow: ellipsis;
      box-shadow: 0 12px 30px rgba(2, 6, 23, 0.45);
    }
  </style>
  <div id="root" data-composition-id="$ID" data-width="$W" data-height="$H">
    <div id="stage" class="stage" data-aspect="16:9">
      <div id="callout-box" class="callout-box">
        <svg id="callout-svg" class="callout-svg" viewBox="0 0 200 120" preserveAspectRatio="none" fill="none">
          <rect id="ring-stroke" x="3" y="3" width="194" height="114" rx="18" data-length="640" stroke="#ff5a1f" stroke-width="4"/>
        </svg>
      </div>
      <div id="callout-pill" class="callout-pill">Key workflow action</div>
    </div>
  </div>
  <script>
    var tl = gsap.timeline({ paused: true });
    var host = document.getElementById('root');
    var stage = document.getElementById('stage');
    var box = document.getElementById('callout-box');
    var strokeEl = document.getElementById('ring-stroke');
    var pill = document.getElementById('callout-pill');

    var W = Number((host && host.getAttribute('data-width')) || "$W") || 1920;
    var H = Number((host && host.getAttribute('data-height')) || "$H") || 1080;
    var clipDur = Number((host && host.getAttribute('data-duration')) || 3) || 3;
    var isPortrait = H > W;

    var rawX = Number(ExecKit.param('x', 50));
    var rawY = Number(ExecKit.param('y', 48));
    var rawW = Number(ExecKit.param('w', 28));
    var rawH = Number(ExecKit.param('h', 16));
    var labelVal = String(ExecKit.param('label', 'Key workflow action'));

    if (stage) {
      stage.setAttribute('data-aspect', isPortrait ? '9:16' : W === H ? '1:1' : '16:9');
    }

    var usePixels = rawX > 100 || rawY > 100 || rawW > 100 || rawH > 100;
    var boxW = Math.max(48, Math.min(Math.round(W * 0.82), Math.round(usePixels ? rawW : (rawW / 100) * W)));
    var boxH = Math.max(36, Math.min(Math.round(H * 0.65), Math.round(usePixels ? rawH : (rawH / 100) * H)));
    var cx = usePixels ? rawX : (rawX / 100) * W;
    var cy = usePixels ? rawY : (rawY / 100) * H;

    var minEdgeX = Math.round(W * 0.085);
    var minEdgeTop = Math.round(H * 0.09);
    var maxEdgeBottom = H - Math.round(H * (isPortrait ? 0.2 : 0.1));

    var leftPx = Math.max(minEdgeX, Math.min(W - minEdgeX - boxW, Math.round(cx - boxW / 2)));
    var topPx = Math.max(minEdgeTop, Math.min(maxEdgeBottom - boxH, Math.round(cy - boxH / 2)));

    var accentBrand = ExecKit.brand('accent') || ExecKit.brand('primary') || '#ff5a1f';
    if (strokeEl) strokeEl.setAttribute('stroke', accentBrand);
    if (box) {
      box.style.left = leftPx + 'px';
      box.style.top = topPx + 'px';
      box.style.width = boxW + 'px';
      box.style.height = boxH + 'px';
    }

    var scale = Math.max(0.75, Math.min(W, H) / 1080);
    if (pill) {
      pill.textContent = labelVal;
      pill.style.borderColor = accentBrand;
      pill.style.fontSize = Math.max(16, Math.round(22 * scale)) + 'px';
      pill.style.left = leftPx + 'px';
      var pillAbove = topPx > minEdgeTop + 68;
      pill.style.top = (pillAbove ? topPx - 56 : Math.min(maxEdgeBottom - 48, topPx + boxH + 14)) + 'px';
    }

    var drawDur = Math.min(0.55, clipDur * 0.42);
    ExecKit.draw(tl, strokeEl, { at: 0.04, dur: drawDur, ease: 'power2.out' });
    if (pill) {
      gsap.set(pill, { y: 12, opacity: 0 });
      tl.to(pill, { y: 0, opacity: 1, duration: Math.min(0.4, clipDur * 0.35), ease: 'power3.out' }, 0.14);
    }

    window.__timelines = window.__timelines || {};
    window.__timelines["$ID"] = tl;
  </script>
</template>`,
};
