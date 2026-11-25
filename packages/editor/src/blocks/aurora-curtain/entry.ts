// Adapted from the Apache-2.0 Hyperframes Aurora showcase relayed by OpenMotion; see UPSTREAM.md.
import type { BlockDefinition } from '../types.js';

export const AURORA_CURTAIN_BLOCK: BlockDefinition = {
  meta: {
    id: 'aurora-curtain',
    name: 'Aurora Curtain',
    family: 'background',
    blurb: 'Layers of luminous color ripple through a night sky with editable rays and drift.',
    defaultMs: 2000,
    minMs: 500,
    maxMs: 30000,
    aspects: ['16:9', '9:16', '1:1', 'any'],
    scope: 'full',
    params: [
      { key: 'bg', type: 'color', label: 'Night sky', default: '#02040c' },
      { key: 'base', type: 'color', label: 'Curtain base', default: '#a533f8' },
      { key: 'accent', type: 'color', label: 'Curtain core', default: '#22ee88' },
      { key: 'tips', type: 'color', label: 'Ray tips', default: '#1694e8' },
      { key: 'intensity', type: 'number', label: 'Brightness', default: 80, min: 0, max: 100 },
      { key: 'curtains', type: 'number', label: 'Curtains', default: 4, min: 1, max: 4 },
      { key: 'speed', type: 'number', label: 'Drift speed', default: 5, min: -10, max: 10 },
      { key: 'waviness', type: 'number', label: 'Waviness', default: 50, min: 0, max: 200 },
      { key: 'ray_detail', type: 'number', label: 'Ray detail', default: 20, min: 0, max: 100 },
      { key: 'height', type: 'number', label: 'Curtain height', default: 120, min: 10, max: 200 },
      { key: 'seed', type: 'number', label: 'Pattern', default: 0, min: 0, max: 100 },
    ],
    assets: [],
    origin: 'hyperframes:aurora',
    license: 'Apache-2.0',
    previewPending: false,
  },
  html: `<template>
  <style>
    #root { position: absolute; inset: 0; overflow: hidden; background: var(--p-bg, #02040c); }
    #stage { position: absolute; inset: 0; }
    .sky { position: absolute; inset: 0; width: 100%; height: 100%; }
    .green { stop-color: var(--p-accent); }
    .violet { stop-color: var(--p-base); }
    .blue { stop-color: var(--p-tips); }
    .rim { fill: none; stroke: var(--p-base); stroke-width: 1.15; opacity: .7; }
    .ray { fill: none; stroke-width: 1.55; }
  </style>
  <div id="root" data-composition-id="$ID" data-width="$W" data-height="$H">
    <div id="stage" class="stage" data-aspect="16:9">
      <svg class="sky" viewBox="0 0 960 540" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
        <defs>
          <linearGradient id="sheet" x1="0%" x2="0%" y1="100%" y2="0%">
            <stop offset="2%" class="violet" stop-opacity=".08"/>
            <stop offset="14%" class="violet" stop-opacity=".82"/>
            <stop offset="35%" class="green" stop-opacity=".52"/>
            <stop offset="57%" class="green" stop-opacity=".29"/>
            <stop offset="79%" class="blue" stop-opacity=".19"/>
            <stop offset="100%" class="blue" stop-opacity="0"/>
          </linearGradient>
          <linearGradient id="rays" x1="0%" x2="0%" y1="100%" y2="0%">
            <stop offset="3%" class="violet" stop-opacity="0"/>
            <stop offset="21%" class="green" stop-opacity=".91"/>
            <stop offset="61%" class="green" stop-opacity=".18"/>
            <stop offset="100%" class="blue" stop-opacity="0"/>
          </linearGradient>
          <linearGradient id="fold-paint">
            <stop offset="0%" stop-color="#6b6b6b"/><stop offset="9%" stop-color="#e8e8e8"/>
            <stop offset="19%" stop-color="#616161"/><stop offset="26%" stop-color="#fcfcfc"/>
            <stop offset="33%" stop-color="#767676"/><stop offset="43%" stop-color="#f1f1f1"/>
            <stop offset="55%" stop-color="#636363"/><stop offset="62%" stop-color="#dddddd"/>
            <stop offset="73%" stop-color="#757575"/><stop offset="84%" stop-color="#ffffff"/>
            <stop offset="91%" stop-color="#808080"/><stop offset="100%" stop-color="#c2c2c2"/>
          </linearGradient>
          <mask id="fold" maskUnits="userSpaceOnUse" x="-120" y="-200" width="1200" height="850">
            <rect x="-120" y="-200" width="1200" height="850" fill="url(#fold-paint)"/>
          </mask>
          <filter id="bloom" x="-18%" y="-40%" width="136%" height="180%">
            <feGaussianBlur stdDeviation="14"/>
          </filter>
        </defs>
        <g id="curtains"></g>
      </svg>
    </div>
  </div>
  <script>
    var root = document.getElementById('root');
    var curtains = document.getElementById('curtains');
    var duration = Number(root.getAttribute('data-duration')) || 2;

    function numberParam(value, min, max) {
      return Math.min(max, Math.max(min, Number(value)));
    }
    var intensity = numberParam(ExecKit.param('intensity', 80), 0, 100) / 100;
    var count = Math.round(numberParam(ExecKit.param('curtains', 4), 1, 4));
    var waves = numberParam(ExecKit.param('waviness', 50), 0, 200) / 50;
    var rayCount = Math.round(6 + numberParam(ExecKit.param('ray_detail', 20), 0, 100) * 0.13);
    var curtainHeight = numberParam(ExecKit.param('height', 120), 10, 200) * 2.3;
    var speed = numberParam(ExecKit.param('speed', 5), -10, 10);
    var seed = numberParam(ExecKit.param('seed', 0), 0, 100);
    root.style.setProperty('--p-bg', String(ExecKit.param('bg', '#02040c')));
    root.style.setProperty('--p-base', String(ExecKit.param('base', '#a533f8')));
    root.style.setProperty('--p-accent', String(ExecKit.param('accent', '#22ee88')));
    root.style.setProperty('--p-tips', String(ExecKit.param('tips', '#1694e8')));

    // The source shader composites four curtains with fixed offsets and weights. Each snapshot here
    // describes their equivalent 2D silhouette, light along the edge and vertical rays.
    var offsets = [0, 3.1, 6.7, 9.4];
    var weights = [1, 0.65, 0.45, 0.3];
    var tl = gsap.timeline({ paused: true });

    function geometry(index, time) {
      var phase = offsets[index] + seed * 0.23 + time * speed * 0.13;
      var lowerEdge = [];
      var upperEdge = [];
      var segments = 10;
      var left = -120;
      var step = 120;
      for (var i = 0; i <= segments; i += 1) {
        var x = left + i * step;
        var y = 342 - index * 34 + waves * (32 * Math.sin(x * 0.008 + phase)
          + 14 * Math.sin(x * 0.019 - 0.6 * phase) + 9 * Math.sin(x * 0.032 + phase * 0.31));
        lowerEdge.push(Math.round(y));
        upperEdge.push(Math.round(y - curtainHeight * (0.84 + 0.16 * Math.cos(x * 0.031 - index))));
      }
      function trace(edge, reverse) {
        var start = reverse ? segments : 0;
        var points = (left + start * step) + ' ' + edge[start];
        for (var j = 1; j <= segments; j += 1) {
          var at = reverse ? segments - j : j;
          var previous = at + (reverse ? 1 : -1);
          var x = left + at * step;
          var middle = x + (reverse ? step : -step) / 2;
          points += ' C ' + middle + ' ' + edge[previous] + ' ' + middle + ' ' + edge[at]
            + ' ' + x + ' ' + edge[at];
        }
        return points;
      }
      var lower = 'M ' + trace(lowerEdge, false);
      var ray = '';
      var random = ExecKit.rng(Math.round(seed) + index * 31);
      for (var r = 0; r < rayCount; r += 1) {
        var rx = -65 + (r + 0.8 * random()) * 1090 / rayCount;
        var location = (rx - left) / step;
        var cell = Math.floor(location);
        var base = lowerEdge[cell] + (location - cell) * (lowerEdge[cell + 1] - lowerEdge[cell]);
        var length = curtainHeight * (0.37 + 0.58 * random());
        ray += ' M ' + Math.round(rx) + ' ' + Math.round(base) + ' l ' + Math.round(3 + 7 * Math.sin(phase + r))
          + ' ' + Math.round(-length);
      }
      return { sheet: lower + ' L ' + trace(upperEdge, true) + ' Z', rim: lower, rays: ray.trim() };
    }

    function path(tag, className, geometry, paint, parentNode) {
      var el = document.createElementNS(curtains.namespaceURI, tag);
      el.setAttribute('class', className);
      if (geometry) el.setAttribute('d', geometry);
      if (paint) el.setAttribute(paint[0], paint[1]);
      parentNode.appendChild(el);
      return el;
    }

    for (var layer = count - 1; layer >= 0; layer -= 1) {
      var from = geometry(layer, 0);
      var to = geometry(layer, duration);
      var group = path('g', 'curtain', '', null, curtains);
      group.setAttribute('opacity', String(intensity * weights[layer]));
      group.setAttribute('mask', 'url(#fold)');
      var glow = path('path', 'soft-edge', from.sheet, ['fill', 'url(#sheet)'], group);
      glow.setAttribute('filter', 'url(#bloom)');
      var sheet = path('path', 'sheet', from.sheet, ['fill', 'url(#sheet)'], group);
      var rays = path('path', 'ray', from.rays, ['stroke', 'url(#rays)'], group);
      var rim = path('path', 'rim', from.rim, null, group);
      tl.to([glow, sheet], { attr: { d: to.sheet }, duration: duration, ease: 'sine.inOut' }, 0);
      tl.to(rays, { attr: { d: to.rays }, duration: duration, ease: 'sine.inOut' }, 0);
      tl.to(rim, { attr: { d: to.rim }, duration: duration, ease: 'sine.inOut' }, 0);
    }

    window.__timelines = window.__timelines || {};
    window.__timelines["$ID"] = tl;
  </script>
</template>`,
};
