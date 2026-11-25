import type { BlockDefinition } from '../types.js';

export const TRANSITION_WIPE_BAR_BLOCK: BlockDefinition = {
  meta: {
    id: 'transition-wipe-bar',
    name: 'Wipe Bar Transition',
    family: 'transition',
    blurb: 'Crisp full-frame geometric slab wipe in any cardinal direction.',
    defaultMs: 600,
    minMs: 500,
    maxMs: 2500,
    aspects: ['16:9', '9:16', '1:1', 'any'],
    scope: 'overlay',
    params: [
      { key: 'color', type: 'color', label: 'Wipe color', default: '#ff5a1f' },
      { key: 'direction', type: 'enum', label: 'Direction', default: 'right', options: ['right', 'left', 'up', 'down'] },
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
      overflow: hidden;
    }
    .wipe-slab {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      background: var(--p-color, var(--brand-accent, #ff5a1f));
      will-change: transform;
    }
  </style>
  <div id="root" data-composition-id="$ID" data-width="$W" data-height="$H">
    <div id="stage" class="stage" data-aspect="16:9">
      <div id="wipe-slab" class="wipe-slab"></div>
    </div>
  </div>
  <script>
    var tl = gsap.timeline({ paused: true });
    var host = document.getElementById('root');
    var stage = document.getElementById('stage');
    var slab = document.getElementById('wipe-slab');

    var W = Number((host && host.getAttribute('data-width')) || "$W") || 1920;
    var H = Number((host && host.getAttribute('data-height')) || "$H") || 1080;
    var clipDur = Number((host && host.getAttribute('data-duration')) || 0.6) || 0.6;
    var isPortrait = H > W;

    var colorVal = String(ExecKit.param('color', '#ff5a1f'));
    var dirVal = String(ExecKit.param('direction', 'right'));

    if (stage) {
      stage.setAttribute('data-aspect', isPortrait ? '9:16' : W === H ? '1:1' : '16:9');
      stage.setAttribute('data-direction', dirVal);
    }
    if (slab) {
      slab.style.background = colorVal;
    }

    var state = { p: 0 };
    function applyWipe() {
      if (!slab) return;
      var offset = (state.p * 200) - 100;
      if (dirVal === 'left') {
        slab.style.transform = 'translate3d(' + (-offset).toFixed(2) + '%, 0, 0)';
      } else if (dirVal === 'up') {
        slab.style.transform = 'translate3d(0, ' + (-offset).toFixed(2) + '%, 0)';
      } else if (dirVal === 'down') {
        slab.style.transform = 'translate3d(0, ' + offset.toFixed(2) + '%, 0)';
      } else {
        slab.style.transform = 'translate3d(' + offset.toFixed(2) + '%, 0, 0)';
      }
    }
    applyWipe();

    var startAt = 0.02;
    var sweepDur = Math.max(0.18, clipDur - 0.04);
    tl.to(state, { p: 1, duration: sweepDur, ease: 'power2.inOut', onUpdate: applyWipe }, startAt);

    window.__timelines = window.__timelines || {};
    window.__timelines["$ID"] = tl;
  </script>
</template>`,
};
