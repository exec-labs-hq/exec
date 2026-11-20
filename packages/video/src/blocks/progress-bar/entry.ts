import type { BlockDefinition } from '../types.js';

export const PROGRESS_BAR_BLOCK: BlockDefinition = {
  meta: {
    id: 'progress-bar',
    name: 'Progress Bar',
    family: 'overlay',
    blurb: 'Linear playback or chapter progress rail pinned to the top or bottom edge.',
    defaultMs: 5000,
    minMs: 1000,
    maxMs: 60000,
    aspects: ['16:9', '9:16', '1:1', 'any'],
    scope: 'overlay',
    params: [
      { key: 'color', type: 'color', label: 'Bar color', default: '#ff5a1f' },
      { key: 'position', type: 'enum', label: 'Position', default: 'bottom', options: ['top', 'bottom'] },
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
    .progress-track {
      position: absolute;
      left: 0;
      right: 0;
      height: 10px;
      background: rgba(15, 23, 42, 0.45);
      overflow: hidden;
    }
    .progress-fill {
      width: 100%;
      height: 100%;
      background: var(--p-color, var(--brand-accent, #ff5a1f));
      transform-origin: 0% 50%;
    }
  </style>
  <div id="root" data-composition-id="$ID" data-width="$W" data-height="$H">
    <div id="stage" class="stage" data-aspect="16:9">
      <div id="progress-track" class="progress-track">
        <div id="progress-fill" class="progress-fill"></div>
      </div>
    </div>
  </div>
  <script>
    var tl = gsap.timeline({ paused: true });
    var host = document.getElementById('root');
    var stage = document.getElementById('stage');
    var trackEl = document.getElementById('progress-track');
    var fillEl = document.getElementById('progress-fill');

    var W = Number((host && host.getAttribute('data-width')) || "$W") || 1920;
    var H = Number((host && host.getAttribute('data-height')) || "$H") || 1080;
    var clipDur = Number((host && host.getAttribute('data-duration')) || 5) || 5;
    var isPortrait = H > W;

    var colorVal = String(ExecKit.param('color', '#ff5a1f'));
    var posVal = String(ExecKit.param('position', 'bottom'));

    if (stage) {
      stage.setAttribute('data-aspect', isPortrait ? '9:16' : W === H ? '1:1' : '16:9');
      stage.setAttribute('data-position', posVal);
    }
    var barH = Math.max(8, Math.round(Math.min(W, H) * 0.009));
    if (trackEl) {
      trackEl.style.height = barH + 'px';
      if (posVal === 'top') {
        trackEl.style.top = '0px';
        trackEl.style.bottom = 'auto';
      } else {
        trackEl.style.top = 'auto';
        trackEl.style.bottom = '0px';
      }
    }
    if (fillEl) {
      fillEl.style.background = colorVal;
    }

    var state = { p: 0 };
    function applyProgress() {
      if (fillEl) {
        fillEl.style.transform = 'scaleX(' + Math.max(0, Math.min(1, state.p)).toFixed(4) + ')';
      }
    }
    applyProgress();

    var fillDur = Math.max(0.4, clipDur - 0.04);
    tl.to(state, { p: 1, duration: fillDur, ease: 'none', onUpdate: applyProgress }, 0);

    window.__timelines = window.__timelines || {};
    window.__timelines["$ID"] = tl;
  </script>
</template>`,
};
