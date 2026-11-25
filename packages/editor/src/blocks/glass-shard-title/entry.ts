// Adapted from the Apache-2.0 Hyperframes showcase relayed by OpenMotion; see UPSTREAM.md.
import type { BlockDefinition } from '../types.js';

export const GLASS_SHARD_TITLE_BLOCK: BlockDefinition = {
  meta: {
    id: 'glass-shard-title',
    name: 'Glass Shard Title',
    family: 'title',
    blurb: 'Iridescent shards fly in, lock into an editable headline, then scatter.',
    defaultMs: 9000,
    minMs: 1800,
    maxMs: 24000,
    aspects: ['16:9', '9:16', '1:1', 'any'],
    scope: 'full',
    params: [
      { key: 'headline', type: 'text', label: 'Headline', default: 'Designed in glass' },
      { key: 'accent', type: 'color', label: 'Glass tint', default: '#899dff' },
      { key: 'color', type: 'color', label: 'Headline color', default: '#f4f7ff' },
      { key: 'bg', type: 'color', label: 'Background', default: '#0a0a0f' },
      { key: 'shard_count', type: 'number', label: 'Shards', default: 8, min: 4, max: 16 },
      { key: 'seed', type: 'number', label: 'Fracture pattern', default: 9973, min: 0, max: 65535 },
      { key: 'fly_in', type: 'number', label: 'Arrival time (s)', default: 2.3, min: 0.2, max: 6 },
      { key: 'fly_out', type: 'number', label: 'Departure time (s)', default: 2.4, min: 0.2, max: 6 },
      { key: 'stagger', type: 'number', label: 'Stagger', default: 0.27, min: 0, max: 0.8 },
      { key: 'tumble', type: 'number', label: 'Tumble (degrees)', default: 85, min: 0, max: 180 },
    ],
    assets: [],
    origin: 'hyperframes:glass-shard-title',
    license: 'Apache-2.0',
    previewPending: false,
  },
  html: `<template>
  <style>
    #root { position: absolute; inset: 0; overflow: hidden; background: var(--p-bg, #0a0a0f);
      font-family: var(--brand-font, Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif); }
    #stage { position: absolute; top: 50%; left: 50%; width: 960px; height: 540px; }
    #assembly { position: absolute; left: 100px; top: 173px; width: 760px; height: 194px; }
    #measure { position: absolute; opacity: 0; pointer-events: none; }
    .glass-shard, .glass-face { position: absolute; inset: 0; }
    .glass-shard {
      opacity: 0;
      background: linear-gradient(var(--light-angle), #e2edffd9, var(--p-accent, #899dff) 26%, #343854 50%, #f2e4ffdb 70%, #576c80);
    }
    .glass-face {
      background:
        linear-gradient(calc(var(--light-angle) + 34deg), transparent 22%, #c3eaff19 46%, transparent 48%, #d5d1ff36 75%, transparent),
        linear-gradient(var(--light-angle), color-mix(in srgb, var(--p-accent, #899dff) 46%, #0c1018), #101127 45%, #242339 72%, #4b4966);
    }
    .glass-face::after { content: ''; position: absolute; inset: 0; pointer-events: none;
      background: linear-gradient(108deg, transparent 25%, #c3edff18 38%, transparent 46%, #f1c7ff14 67%, transparent 81%); }
    .glass-headline { font-size: var(--headline-size, 86px); font-weight: 700; line-height: 1.03;
      letter-spacing: -.06em; white-space: nowrap; color: var(--p-color, #f4f7ff); }
    .glass-face > .glass-headline { position: absolute; inset: 0; display: grid; place-items: center;
      text-shadow: .02em .04em .035em #100c1dcc; }
  </style>
  <div id="root" data-composition-id="$ID" data-width="$W" data-height="$H">
    <div id="stage" class="stage" data-aspect="16:9">
      <div id="assembly"></div>
      <span id="measure" class="glass-headline"></span>
    </div>
  </div>
  <script>
    var root = document.getElementById('root');
    var stage = document.getElementById('stage');
    var assembly = document.getElementById('assembly');
    var measure = document.getElementById('measure');
    var width = Number(root.getAttribute('data-width')) || 960;
    var height = Number(root.getAttribute('data-height')) || 540;
    var duration = Number(root.getAttribute('data-duration')) || 9;
    var scale = Math.min(width / 960, height / 540);
    stage.style.transform = 'translate(-50%, -50%) scale(' + scale + ')';

    function numberParam(value, min, max) {
      return Math.min(max, Math.max(min, Number(value)));
    }
    var headline = String(ExecKit.param('headline', 'Designed in glass')).trim().slice(0, 60) || 'Designed in glass';
    var count = Math.round(numberParam(ExecKit.param('shard_count', 8), 4, 16));
    var seed = Math.round(numberParam(ExecKit.param('seed', 9973), 0, 65535));
    var stagger = numberParam(ExecKit.param('stagger', 0.27), 0, 0.8);
    var tumble = numberParam(ExecKit.param('tumble', 85), 0, 180);
    var inLength = numberParam(ExecKit.param('fly_in', 2.3), 0.2, 6);
    var outLength = numberParam(ExecKit.param('fly_out', 2.4), 0.2, 6);
    var random = ExecKit.rng(seed);
    root.style.setProperty('--p-bg', String(ExecKit.param('bg', '#0a0a0f')));
    root.style.setProperty('--p-color', String(ExecKit.param('color', '#f4f7ff')));
    root.style.setProperty('--p-accent', String(ExecKit.param('accent', '#899dff')));
    measure.textContent = headline;
    var fitted = ExecKit.fit(measure, { min: 17, max: 86, maxWidth: 675, maxHeight: 100 });
    root.style.setProperty('--headline-size', fitted + 'px');

    // Preserve the showcase's lead, tail and minimum hold. Shorter trims scale each flight proportionally.
    var timingScale = Math.min(1, duration / 1.8);
    var inStart = 0.12 * timingScale;
    var outEnd = duration - 0.35 * timingScale;
    var available = outEnd - inStart - 0.5 * timingScale;
    var flightScale = Math.min(1, available / (inLength + outLength));
    inLength *= flightScale;
    outLength *= flightScale;
    var outStart = outEnd - outLength;

    var timeline = gsap.timeline({ paused: true });
    timeline.fromTo(assembly, { rotation: -0.65 }, { rotation: 0.65, duration: duration, ease: 'sine.inOut' }, 0);

    // Angular cells share a diagonal seam and have separately seeded fracture points along both edges.
    function splitEdges(columns, wiggle) {
      var edges = [0];
      for (var i = 1; i < columns; i += 1) {
        edges.push((i + (random() - 0.5) * wiggle) * 100 / columns);
      }
      edges.push(100);
      return edges;
    }

    function edgePoint(x, edge) {
      if (edge === 1) return [x, 50 + (x - 50) * 0.28];
      var endCut = Math.abs(x - 50) * 0.24;
      return edge === 0 ? [x, 8 + endCut + random() * 7] : [x, 92 - endCut - random() * 7];
    }

    function polygon(points, cx, cy, shrink) {
      return 'polygon(' + points.map(function (point) {
        return (cx + (point[0] - cx) * shrink) + '% ' + (cy + (point[1] - cy) * shrink) + '%';
      }).join(',') + ')';
    }

    function shard(points) {
      var cx = (points[0][0] + points[1][0] + points[2][0] + points[3][0]) / 4;
      var cy = (points[0][1] + points[1][1] + points[2][1] + points[3][1]) / 4;
      var piece = document.createElement('div');
      var face = document.createElement('div');
      var label = document.createElement('span');
      piece.className = 'glass-shard';
      piece.setAttribute('aria-hidden', 'true');
      piece.style.clipPath = polygon(points, cx, cy, 0.965);
      piece.style.transformOrigin = cx + '% ' + cy + '%';
      piece.style.setProperty('--light-angle', Math.round(60 + random() * 215) + 'deg');
      face.className = 'glass-face';
      face.style.clipPath = polygon(points, cx, cy, 0.922);
      label.className = 'glass-headline';
      label.textContent = headline;
      face.appendChild(label);
      piece.appendChild(face);
      assembly.appendChild(piece);

      var side = cx < 50 ? -1 : 1;
      var flightX = side * (490 + random() * 220);
      var flightY = (cy < 50 ? -1 : 1) * (36 + random() * 162);
      var spin = (random() < 0.5 ? -1 : 1) * tumble * (0.58 + random() * 0.42);
      var inDelay = random() * inLength * stagger;
      var outDelay = random() * outLength * stagger;
      var inAt = inStart + inDelay;
      var outAt = outStart + outDelay;
      var inSpan = inLength - inDelay;
      var outSpan = outLength - outDelay;

      timeline.fromTo(piece, { x: flightX, y: flightY, scale: 0.55 },
        { x: 0, y: 0, scale: 1, duration: inSpan, ease: 'expo.out' }, inAt);
      timeline.fromTo(piece, { rotation: spin }, { rotation: 0, duration: inSpan, ease: 'power1.out' }, inAt);
      timeline.to(piece, { opacity: 1, duration: inSpan * 0.34, ease: 'power1.out' }, inAt);
      timeline.to(piece, { x: flightX, y: flightY * 1.5, scale: 1.28, rotation: -spin,
        duration: outSpan, ease: 'power1.in' }, outAt);
      timeline.to(piece, { opacity: 0, duration: outSpan * 0.64, ease: 'power1.in' }, outAt + outSpan * 0.36);
    }

    for (var row = 0; row < 2; row += 1) {
      var columns = row === 0 ? Math.ceil(count / 2) : Math.floor(count / 2);
      var tops = splitEdges(columns, 0.48).map(function (x) { return edgePoint(x, row); });
      var bottoms = splitEdges(columns, 0.48).map(function (x) { return edgePoint(x, row + 1); });
      for (var column = 0; column < columns; column += 1) {
        shard([tops[column], tops[column + 1], bottoms[column + 1], bottoms[column]]);
      }
    }

    window.__timelines = window.__timelines || {};
    window.__timelines["$ID"] = timeline;
  </script>
</template>`,
};
