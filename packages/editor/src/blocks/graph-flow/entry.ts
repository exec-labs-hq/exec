import type { BlockDefinition } from '../types.js';

export const GRAPH_FLOW_BLOCK: BlockDefinition = {
  meta: {
    id: 'graph-flow',
    name: 'Connected Systems Graph',
    family: 'ui',
    blurb: 'A hub node connects to app cards with drawn links and pulses of data travelling in.',
    defaultMs: 8000,
    minMs: 4000,
    maxMs: 20000,
    aspects: ['16:9', '9:16', '1:1', 'any'],
    scope: 'overlay',
    params: [
      { key: 'hub', type: 'text', label: 'Hub label', default: 'Agent' },
      { key: 'nodes', type: 'text', label: 'Connected apps (one per line, up to 8)', default: 'Slack\nDrive\nJira\nSalesforce\nNotion\nGitHub' },
      { key: 'accent', type: 'color', label: 'Accent color', default: '#7c5cff' },
    ],
    assets: [],
    origin: 'exec',
    license: 'original',
    previewPending: false,
  },
  html: `<template>
  <style>
    #root { position: absolute; inset: 0; overflow: hidden;
      font-family: var(--brand-font, Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif); }
    #root *, #root *::before, #root *::after { box-sizing: border-box; }
    .stage { position: absolute; inset: 0; }
    .links { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; }
    .node { position: absolute; display: flex; align-items: center; background: #ffffff; color: #1d1636;
      box-shadow: 0 18px 48px rgba(60, 40, 140, 0.16), 0 2px 8px rgba(60, 40, 140, 0.08); will-change: transform, opacity; }
    .badge { flex: none; display: flex; align-items: center; justify-content: center; border-radius: 50%; color: #ffffff; font-weight: 700; }
    .name { font-weight: 600; letter-spacing: -0.01em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .hub { position: absolute; display: flex; align-items: center; justify-content: center; flex-direction: column;
      background: #ffffff; color: #1d1636; will-change: transform, opacity;
      box-shadow: 0 30px 80px rgba(60, 40, 140, 0.26), 0 4px 14px rgba(60, 40, 140, 0.12); }
    .hubname { font-weight: 700; letter-spacing: -0.02em; }
    .ring { position: absolute; border-radius: 50%; border: 2px solid var(--p-accent, #7c5cff); opacity: 0; }
  </style>
  <div id="root" data-composition-id="$ID" data-width="$W" data-height="$H">
    <div id="stage" class="stage" data-aspect="16:9">
      <svg id="links" class="links"></svg>
    </div>
  </div>
  <script>
    var tl = gsap.timeline({ paused: true });
    var host = document.getElementById('root');
    var W = Number((host && host.getAttribute('data-width')) || "$W") || 1920;
    var H = Number((host && host.getAttribute('data-height')) || "$H") || 1080;
    var clipDur = Number((host && host.getAttribute('data-duration')) || 8) || 8;
    var portrait = H > W;
    var u = Math.min(W, H) / 1080;
    var hubText = String(ExecKit.param('hub', 'Agent'));
    var nodesText = String(ExecKit.param('nodes', 'Slack\\nDrive\\nJira\\nSalesforce\\nNotion\\nGitHub'));
    var accent = String(ExecKit.param('accent', '#7c5cff'));
    var labels = nodesText.split('\\n').map(function (s) { return s.trim(); }).filter(Boolean).slice(0, 8);
    if (labels.length < 2) labels = ['Slack', 'Drive'];
    var palette = [accent, '#3b82f6', '#f97316', '#10b981', '#eab308', '#ec4899', '#06b6d4', '#8b5cf6'];

    var stage = document.getElementById('stage');
    var svg = document.getElementById('links');
    svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
    stage.style.setProperty('--p-accent', accent);

    var cx = W / 2, cy = H / 2;
    var hubSize = Math.round((portrait ? 250 : 270) * u);
    var half = Math.ceil(labels.length / 2);
    var groups = [labels.slice(0, half), labels.slice(half)];
    var nodeH = Math.round(92 * u);
    var nodeW, cards = [];

    if (portrait) {
      var perRow = Math.max(groups[0].length, groups[1].length);
      nodeW = Math.round(Math.min(330 * u, (W * 0.92 - (perRow - 1) * 18 * u) / perRow));
    } else {
      nodeW = Math.round(Math.min(360 * u, W * 0.2));
    }

    function place(group, side) {
      var n = group.length;
      group.forEach(function (label, i) {
        var x, y;
        if (portrait) {
          var gap = 18 * u;
          var rowW = n * nodeW + (n - 1) * gap;
          x = cx - rowW / 2 + i * (nodeW + gap) + nodeW / 2;
          y = cy + (side === 0 ? -1 : 1) * (hubSize / 2 + 330 * u);
        } else {
          var spread = Math.min(H * 0.74, n * 170 * u);
          var step = n > 1 ? spread / (n - 1) : 0;
          x = cx + (side === 0 ? -1 : 1) * Math.min(W * 0.31, 600 * u);
          y = cy - (n > 1 ? spread / 2 : 0) + i * step;
        }
        cards.push({ label: label, x: x, y: y, side: side, idx: cards.length });
      });
    }
    place(groups[0], 0);
    place(groups[1], 1);

    var hub = document.createElement('div');
    hub.className = 'hub';
    hub.style.left = (cx - hubSize / 2) + 'px';
    hub.style.top = (cy - hubSize / 2) + 'px';
    hub.style.width = hub.style.height = hubSize + 'px';
    hub.style.borderRadius = Math.round(hubSize * 0.3) + 'px';
    var spark = document.createElement('div');
    spark.style.width = spark.style.height = Math.round(hubSize * 0.28) + 'px';
    spark.style.borderRadius = '50%';
    spark.style.background = accent;
    spark.style.marginBottom = Math.round(hubSize * 0.08) + 'px';
    var hubName = document.createElement('div');
    hubName.className = 'hubname';
    hubName.style.fontSize = Math.round(hubSize * 0.17) + 'px';
    hubName.textContent = hubText;
    hub.appendChild(spark);
    hub.appendChild(hubName);

    var rings = [];
    for (var r = 0; r < 3; r += 1) {
      var ring = document.createElement('div');
      ring.className = 'ring';
      ring.style.left = (cx - hubSize / 2) + 'px';
      ring.style.top = (cy - hubSize / 2) + 'px';
      ring.style.width = ring.style.height = hubSize + 'px';
      ring.style.borderRadius = Math.round(hubSize * 0.3) + 'px';
      stage.appendChild(ring);
      rings.push(ring);
    }

    // Length of the cubic link, summed over short chords, so no layout API is needed.
    function bezierLength(sx, sy, c1x, c1y, c2x, c2y, ex, ey) {
      var total = 0, px = sx, py = sy;
      for (var s = 1; s <= 32; s += 1) {
        var t = s / 32, q = 1 - t;
        var x = q * q * q * sx + 3 * q * q * t * c1x + 3 * q * t * t * c2x + t * t * t * ex;
        var y = q * q * q * sy + 3 * q * q * t * c1y + 3 * q * t * t * c2y + t * t * t * ey;
        total += Math.sqrt((x - px) * (x - px) + (y - py) * (y - py));
        px = x; py = y;
      }
      return total;
    }
    function attrs(o) {
      return Object.keys(o).map(function (k) { return k + '="' + o[k] + '"'; }).join(' ');
    }

    var lineEls = [], pulseEls = [], nodeEls = [], lens = [], markup = '';
    cards.forEach(function (c, i) {
      var sx, sy, ex, ey, d, len;
      if (portrait) {
        sx = cx; sy = cy + (c.side === 0 ? -1 : 1) * hubSize / 2;
        ex = c.x; ey = c.y + (c.side === 0 ? 1 : -1) * nodeH / 2;
        var my = (sy + ey) / 2;
        d = 'M' + sx + ' ' + sy + ' C' + sx + ' ' + my + ' ' + ex + ' ' + my + ' ' + ex + ' ' + ey;
        len = bezierLength(sx, sy, sx, my, ex, my, ex, ey);
      } else {
        sx = cx + (c.side === 0 ? -1 : 1) * hubSize / 2; sy = cy;
        ex = c.x + (c.side === 0 ? 1 : -1) * nodeW / 2; ey = c.y;
        var mx = (sx + ex) / 2;
        d = 'M' + sx + ' ' + sy + ' C' + mx + ' ' + sy + ' ' + mx + ' ' + ey + ' ' + ex + ' ' + ey;
        len = bezierLength(sx, sy, mx, sy, mx, ey, ex, ey);
      }
      var color = palette[i % palette.length];
      lens.push(len);
      markup += '<path ' + attrs({ d: d, fill: 'none', stroke: color, 'stroke-opacity': '0.35', 'stroke-width': Math.max(2, Math.round(3 * u)), 'stroke-linecap': 'round' }) + '/>'
        + '<path ' + attrs({ d: d, fill: 'none', stroke: color, 'stroke-width': Math.max(3, Math.round(5 * u)), 'stroke-linecap': 'round',
          'stroke-dasharray': Math.round(len * 0.12) + ' ' + Math.round(len * 2), 'stroke-dashoffset': Math.round(len * 0.12), opacity: '0' }) + '/>';

      var node = document.createElement('div');
      node.className = 'node';
      node.style.left = (c.x - nodeW / 2) + 'px';
      node.style.top = (c.y - nodeH / 2) + 'px';
      node.style.width = nodeW + 'px';
      node.style.height = nodeH + 'px';
      node.style.borderRadius = Math.round(nodeH * 0.3) + 'px';
      node.style.padding = '0 ' + Math.round(22 * u) + 'px';
      var badge = document.createElement('span');
      badge.className = 'badge';
      badge.style.width = badge.style.height = Math.round(52 * u) + 'px';
      badge.style.fontSize = Math.round(26 * u) + 'px';
      badge.style.marginRight = Math.round(16 * u) + 'px';
      badge.style.background = color;
      badge.textContent = c.label.charAt(0).toUpperCase();
      var nm = document.createElement('span');
      nm.className = 'name';
      nm.style.fontSize = Math.round(30 * u) + 'px';
      nm.textContent = c.label;
      node.appendChild(badge); node.appendChild(nm);
      stage.appendChild(node);
      nodeEls.push(node);
    });
    stage.appendChild(hub);
    svg.innerHTML = markup;
    var paths = svg.querySelectorAll('path');
    cards.forEach(function (c, i) { lineEls.push(paths[i * 2]); pulseEls.push(paths[i * 2 + 1]); });

    var t0 = Math.min(0.15, clipDur * 0.03);
    gsap.set(hub, { scale: 0.6, opacity: 0, transformOrigin: '50% 50%' });
    gsap.set(nodeEls, { scale: 0.7, opacity: 0, transformOrigin: '50% 50%' });
    lineEls.forEach(function (el, i) {
      gsap.set(el, { strokeDasharray: lens[i], strokeDashoffset: lens[i] });
    });

    tl.to(hub, { scale: 1, opacity: 1, duration: 0.6, ease: 'back.out(1.6)' }, t0);
    rings.forEach(function (ring, i) {
      var at = t0 + 0.45 + i * 0.35;
      tl.fromTo(ring, { scale: 1, opacity: 0.55 }, { scale: 1.9, opacity: 0, duration: 1.1, ease: 'power2.out' }, at);
    });
    var stagger = Math.min(0.14, (clipDur * 0.25) / cards.length);
    cards.forEach(function (c, i) {
      var at = t0 + 0.55 + i * stagger;
      tl.to(lineEls[i], { strokeDashoffset: 0, duration: 0.7, ease: 'power2.inOut' }, at);
      tl.to(nodeEls[i], { scale: 1, opacity: 1, duration: 0.45, ease: 'back.out(1.5)' }, at + 0.5);
    });
    var pulseStart = t0 + 0.55 + cards.length * stagger + 1.0;
    var pulseDur = 1.2;
    var rounds = Math.max(1, Math.min(3, Math.floor((clipDur - pulseStart - 0.2) / (pulseDur + 0.3))));
    for (var k = 0; k < rounds; k += 1) {
      cards.forEach(function (c, i) {
        var at = pulseStart + k * (pulseDur + 0.3) + i * 0.08;
        tl.fromTo(pulseEls[i], { opacity: 1, strokeDashoffset: -lens[i] }, { strokeDashoffset: lens[i] * 0.12, duration: pulseDur, ease: 'power1.inOut' }, at);
        tl.set(pulseEls[i], { opacity: 0 }, at + pulseDur);
      });
    }

    window.__timelines = window.__timelines || {};
    window.__timelines["$ID"] = tl;
  </script>
</template>`,
};
