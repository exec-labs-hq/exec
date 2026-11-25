import type { BlockDefinition } from '../types.js';

export const BG_MESH_BLOCK: BlockDefinition = {
  meta: {
    id: 'bg-mesh',
    name: 'Soft Mesh Background',
    family: 'background',
    blurb: 'Pastel mesh gradient with a fine fading grid and slow drifting light.',
    defaultMs: 6000,
    minMs: 1000,
    maxMs: 60000,
    aspects: ['16:9', '9:16', '1:1', 'any'],
    scope: 'full',
    params: [
      { key: 'bg', type: 'color', label: 'Base color', default: '#ffd9ec' },
      { key: 'accent', type: 'color', label: 'Glow color', default: '#d9ccff' },
      { key: 'warm', type: 'color', label: 'Warm color', default: '#fff1df' },
      { key: 'grid', type: 'bool', label: 'Grid lines', default: true },
      { key: 'drift', type: 'number', label: 'Drift', default: 1, min: 0, max: 3 },
    ],
    assets: [],
    origin: 'exec',
    license: 'original',
    previewPending: false,
  },
  html: `<template>
  <style>
    #root { position: absolute; inset: 0; overflow: hidden; background: var(--p-bg, #ffd9ec); }
    #stage { position: absolute; inset: 0; }
    #root *, #root *::before, #root *::after { box-sizing: border-box; }
    .blob { position: absolute; border-radius: 50%; will-change: transform; }
    .grid { position: absolute; inset: 0; opacity: 0;
      -webkit-mask-image: radial-gradient(ellipse at 50% 50%, #000 30%, transparent 88%);
      mask-image: radial-gradient(ellipse at 50% 50%, #000 30%, transparent 88%); }
    .wash { position: absolute; inset: 0; background: linear-gradient(180deg, rgba(255,255,255,0.35), rgba(255,255,255,0) 55%); }
  </style>
  <div id="root" data-composition-id="$ID" data-width="$W" data-height="$H">
    <div id="stage" class="stage" data-aspect="16:9">
    <div id="b1" class="blob"></div>
    <div id="b2" class="blob"></div>
    <div id="b3" class="blob"></div>
    <div class="wash"></div>
    <div id="grid" class="grid"></div>
    </div>
  </div>
  <script>
    var tl = gsap.timeline({ paused: true });
    var host = document.getElementById('root');
    var W = Number((host && host.getAttribute('data-width')) || "$W") || 1920;
    var H = Number((host && host.getAttribute('data-height')) || "$H") || 1080;
    var clipDur = Number((host && host.getAttribute('data-duration')) || 5) || 5;
    var R = Math.max(W, H);

    var cA = String(ExecKit.param('bg', '#ffd9ec'));
    var cB = String(ExecKit.param('accent', '#d9ccff'));
    var cC = String(ExecKit.param('warm', '#fff1df'));
    var gridOn = String(ExecKit.param('grid', 'true')) !== 'false';
    var drift = Number(ExecKit.param('drift', 1)) || 0;
    var b1 = document.getElementById('b1');
    var b2 = document.getElementById('b2');
    var b3 = document.getElementById('b3');
    var grid = document.getElementById('grid');
    host.style.background = cA;
    function blobGrad(c) {
      var m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(c.trim());
      if (!m) return 'radial-gradient(circle, ' + c + ' 0%, transparent 74%)';
      var h = m[1].length === 3 ? m[1][0]+m[1][0]+m[1][1]+m[1][1]+m[1][2]+m[1][2] : m[1];
      var r = parseInt(h.slice(0,2),16), g = parseInt(h.slice(2,4),16), b = parseInt(h.slice(4,6),16);
      var rgb = r + ',' + g + ',' + b;
      return 'radial-gradient(circle, rgba(' + rgb + ',0.95) 0%, rgba(' + rgb + ',0.72) 34%, rgba(' + rgb + ',0.26) 62%, rgba(' + rgb + ',0) 80%)';
    }
    function place(el, color, size, x, y) {
      var s = size * 1.28;
      el.style.width = el.style.height = Math.round(R * s) + 'px';
      el.style.left = Math.round(W * x - R * s / 2) + 'px';
      el.style.top = Math.round(H * y - R * s / 2) + 'px';
      el.style.background = blobGrad(color);
    }
    place(b1, cB, 0.7, 0.78, 0.2);
    place(b2, cC, 0.65, 0.2, 0.85);
    place(b3, cB, 0.5, 0.1, 0.1);
    var cell = Math.max(28, Math.round(R / 34));
    grid.style.backgroundImage = 'linear-gradient(to right, rgba(120,90,200,0.14) 1px, transparent 1px), linear-gradient(to bottom, rgba(120,90,200,0.14) 1px, transparent 1px)';
    grid.style.backgroundSize = cell + 'px ' + cell + 'px';
    if (!gridOn) grid.style.display = 'none';
    var travel = R * 0.14 * drift;
    tl.fromTo(b1, { x: 0, y: 0 }, { x: -travel, y: travel * 0.6, duration: clipDur, ease: 'sine.inOut' }, 0);
    tl.fromTo(b2, { x: 0, y: 0 }, { x: travel * 0.9, y: -travel * 0.7, duration: clipDur, ease: 'sine.inOut' }, 0);
    tl.fromTo(b3, { x: 0, y: 0 }, { x: travel * 0.6, y: travel, duration: clipDur, ease: 'sine.inOut' }, 0);
    tl.to(grid, { opacity: 1, duration: Math.min(0.8, clipDur * 0.3), ease: 'power2.out' }, 0);
    window.__timelines = window.__timelines || {};
    window.__timelines["$ID"] = tl;
  </script>
</template>`,
};
