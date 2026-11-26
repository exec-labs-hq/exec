import type { BlockDefinition } from '../types.js';

export const BG_NIGHT_BLOCK: BlockDefinition = {
  meta: {
    id: 'bg-night',
    name: 'Night Glow Background',
    family: 'background',
    blurb: 'Near-black field with soft colored glows, a faint grid and a vignette.',
    defaultMs: 6000,
    minMs: 1000,
    maxMs: 60000,
    aspects: ['16:9', '9:16', '1:1', 'any'],
    scope: 'full',
    params: [
      { key: 'bg', type: 'color', label: 'Base color', default: '#07080f' },
      { key: 'accent', type: 'color', label: 'Main glow', default: '#5b5bff' },
      { key: 'glow2', type: 'color', label: 'Accent glow', default: '#ff5a1f' },
      { key: 'grid', type: 'bool', label: 'Grid lines', default: true },
    ],
    assets: [],
    origin: 'exec',
    license: 'original',
    previewPending: false,
  },
  html: `<template>
  <style>
    #root { position: absolute; inset: 0; overflow: hidden; background: var(--p-bg, #07080f); }
    #stage { position: absolute; inset: 0; }
    #root *, #root *::before, #root *::after { box-sizing: border-box; }
    .glow { position: absolute; border-radius: 50%; will-change: transform, opacity; }
    .vig { position: absolute; inset: 0; background: radial-gradient(ellipse at 50% 50%, rgba(0,0,0,0) 45%, rgba(0,0,0,0.65) 100%); }
    .grid { position: absolute; inset: 0; opacity: 0;
      -webkit-mask-image: radial-gradient(ellipse at 50% 55%, #000 15%, transparent 75%);
      mask-image: radial-gradient(ellipse at 50% 55%, #000 15%, transparent 75%); }
  </style>
  <div id="root" data-composition-id="$ID" data-width="$W" data-height="$H">
    <div id="stage" class="stage" data-aspect="16:9">
    <div id="g1" class="glow"></div>
    <div id="g2" class="glow"></div>
    <div id="grid" class="grid"></div>
    <div class="vig"></div>
    </div>
  </div>
  <script>
    var tl = gsap.timeline({ paused: true });
    var host = document.getElementById('root');
    var W = Number((host && host.getAttribute('data-width')) || "$W") || 1920;
    var H = Number((host && host.getAttribute('data-height')) || "$H") || 1080;
    var clipDur = Number((host && host.getAttribute('data-duration')) || 5) || 5;
    var R = Math.max(W, H);

    var base = String(ExecKit.param('bg', '#07080f'));
    var glow = String(ExecKit.param('accent', '#5b5bff'));
    var glow2 = String(ExecKit.param('glow2', '#ff5a1f'));
    var gridOn = String(ExecKit.param('grid', 'true')) !== 'false';
    var g1 = document.getElementById('g1');
    var g2 = document.getElementById('g2');
    var grid = document.getElementById('grid');
    host.style.background = base;
    function glowGrad(c) {
      var m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(c.trim());
      if (!m) return 'radial-gradient(circle, ' + c + ' 0%, transparent 72%)';
      var h = m[1].length === 3 ? m[1][0]+m[1][0]+m[1][1]+m[1][1]+m[1][2]+m[1][2] : m[1];
      var r = parseInt(h.slice(0,2),16), g = parseInt(h.slice(2,4),16), b = parseInt(h.slice(4,6),16);
      var rgb = r + ',' + g + ',' + b;
      return 'radial-gradient(circle, rgba(' + rgb + ',1) 0%, rgba(' + rgb + ',0.62) 28%, rgba(' + rgb + ',0.2) 56%, rgba(' + rgb + ',0) 76%)';
    }
    function place(el, color, size, x, y, alpha) {
      var s = size * 1.45;
      el.style.width = el.style.height = Math.round(R * s) + 'px';
      el.style.left = Math.round(W * x - R * s / 2) + 'px';
      el.style.top = Math.round(H * y - R * s / 2) + 'px';
      el.style.background = glowGrad(color);
      el.style.opacity = String(alpha);
    }
    place(g1, glow, 0.62, 0.5, 0.62, 0.5);
    place(g2, glow2, 0.4, 0.82, 0.18, 0.28);
    var cell = Math.max(28, Math.round(R / 30));
    grid.style.backgroundImage = 'linear-gradient(to right, rgba(255,255,255,0.07) 1px, transparent 1px), linear-gradient(to bottom, rgba(255,255,255,0.07) 1px, transparent 1px)';
    grid.style.backgroundSize = cell + 'px ' + cell + 'px';
    if (!gridOn) grid.style.display = 'none';
    tl.fromTo(g1, { scale: 0.85 }, { scale: 1.15, duration: clipDur, ease: 'sine.inOut' }, 0);
    tl.fromTo(g2, { x: 0, y: 0 }, { x: -R * 0.1, y: R * 0.08, duration: clipDur, ease: 'sine.inOut' }, 0);
    tl.to(grid, { opacity: 1, duration: Math.min(0.8, clipDur * 0.3), ease: 'power2.out' }, 0);
    window.__timelines = window.__timelines || {};
    window.__timelines["$ID"] = tl;
  </script>
</template>`,
};
