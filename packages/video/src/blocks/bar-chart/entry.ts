import type { BlockDefinition } from '../types.js';

export const BAR_CHART_BLOCK: BlockDefinition = {
  meta: {
    id: 'bar-chart',
    name: 'Bar Chart',
    family: 'data',
    blurb: 'Horizontal comparison bar chart with animated fills and tabular numeric values.',
    defaultMs: 4000,
    minMs: 1800,
    maxMs: 15000,
    aspects: ['16:9', '9:16', '1:1', 'any'],
    scope: 'full',
    params: [
      { key: 'title', type: 'text', label: 'Chart title', default: 'Quarterly Throughput' },
      { key: 'data', type: 'text', label: 'Data rows (label:value)', default: 'Q1:42\nQ2:68\nQ3:84\nQ4:112' },
      { key: 'color', type: 'color', label: 'Bar color', default: '#3b82f6' },
      { key: 'max', type: 'number', label: 'Max scale (0 = auto)', default: 0, min: 0, max: 1000000000 },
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
      flex-direction: column;
      justify-content: center;
      padding: 9% 8.5% 10% 8.5%;
      background: var(--brand-bg, #0b1120);
      color: var(--brand-text, #f8fafc);
    }
    .stage[data-aspect="9:16"] {
      padding: 10% 8.5% 20% 8.5%;
    }
    .chart-title {
      margin: 0 0 28px 0;
      font-weight: 800;
      letter-spacing: -0.025em;
      line-height: 1.15;
    }
    .chart-rows {
      display: flex;
      flex-direction: column;
      gap: 18px;
      width: 100%;
    }
    .bar-row {
      display: flex;
      align-items: center;
      gap: 18px;
      width: 100%;
    }
    .bar-label {
      width: 18%;
      min-width: 72px;
      font-weight: 600;
      color: #cbd5e1;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .bar-track {
      flex: 1;
      height: 30px;
      border-radius: 8px;
      background: #1e293b;
      overflow: hidden;
    }
    .bar-fill {
      height: 100%;
      border-radius: 8px;
      background: var(--p-color, var(--brand-accent, #3b82f6));
      transform-origin: 0% 50%;
    }
    .bar-val {
      width: 88px;
      text-align: right;
      font-weight: 700;
      font-variant-numeric: tabular-nums;
      color: #f8fafc;
    }
  </style>
  <div id="root" data-composition-id="$ID" data-width="$W" data-height="$H">
    <div id="stage" class="stage" data-aspect="16:9">
      <h2 id="chart-title" class="chart-title">Quarterly Throughput</h2>
      <div id="chart-rows" class="chart-rows"></div>
    </div>
  </div>
  <script>
    var tl = gsap.timeline({ paused: true });
    var host = document.getElementById('root');
    var stage = document.getElementById('stage');
    var titleEl = document.getElementById('chart-title');
    var rowsEl = document.getElementById('chart-rows');

    var W = Number((host && host.getAttribute('data-width')) || "$W") || 1920;
    var H = Number((host && host.getAttribute('data-height')) || "$H") || 1080;
    var clipDur = Number((host && host.getAttribute('data-duration')) || 4) || 4;
    var isPortrait = H > W;

    var titleVal = String(ExecKit.param('title', 'Quarterly Throughput'));
    var dataRaw = String(ExecKit.param('data', 'Q1:42\\nQ2:68\\nQ3:84\\nQ4:112'));
    var colorVal = String(ExecKit.param('color', '#3b82f6'));
    var maxParam = Number(ExecKit.param('max', 0)) || 0;

    if (stage) {
      stage.setAttribute('data-aspect', isPortrait ? '9:16' : W === H ? '1:1' : '16:9');
      stage.style.padding = Math.round(H * 0.09) + 'px ' + Math.round(W * 0.085) + 'px ' + Math.round(H * (isPortrait ? 0.2 : 0.1)) + 'px';
    }
    var scale = Math.max(0.75, Math.min(W, H) / 1080);
    if (titleEl) {
      titleEl.textContent = titleVal;
      ExecKit.fit(titleEl, { maxWidth: Math.round(W * 0.82), maxHeight: 84, min: 24, max: Math.round(52 * scale) });
      gsap.set(titleEl, { y: 18, opacity: 0 });
      tl.to(titleEl, { y: 0, opacity: 1, duration: Math.min(0.45, clipDur * 0.28), ease: 'power3.out' }, 0.04);
    }

    var lines = dataRaw.split('\\n');
    var items = [];
    var autoMax = 1;
    for (var i = 0; i < lines.length; i += 1) {
      var line = lines[i].trim();
      if (!line || items.length >= 8) continue;
      var sep = line.indexOf(':');
      var lbl = sep === -1 ? line : line.slice(0, sep).trim();
      var num = sep === -1 ? 0 : Number(line.slice(sep + 1).trim());
      if (!isFinite(num)) num = 0;
      if (num > autoMax) autoMax = num;
      items.push({ label: lbl || ('Row ' + (items.length + 1)), value: num });
    }
    if (items.length === 0) items.push({ label: 'A', value: 50 });

    var scaleMax = maxParam > 0 ? maxParam : autoMax;
    if (stage) stage.setAttribute('data-scale-max', String(scaleMax));

    var barDur = Math.max(0.35, Math.min(0.95, clipDur * 0.45));
    if (rowsEl) {
      rowsEl.textContent = '';
      for (var r = 0; r < items.length; r += 1) {
        var row = document.createElement('div');
        row.className = 'bar-row';
        var lblEl = document.createElement('div');
        lblEl.className = 'bar-label';
        lblEl.style.fontSize = Math.max(16, Math.round(24 * scale)) + 'px';
        lblEl.textContent = items[r].label;

        var track = document.createElement('div');
        track.className = 'bar-track';
        track.style.height = Math.max(22, Math.round(32 * scale)) + 'px';
        var fill = document.createElement('div');
        fill.className = 'bar-fill';
        var pct = Math.max(2, Math.min(100, (items[r].value / scaleMax) * 100));
        fill.style.width = pct.toFixed(2) + '%';
        fill.style.background = colorVal;
        track.appendChild(fill);

        var valEl = document.createElement('div');
        valEl.className = 'bar-val';
        valEl.style.fontSize = Math.max(16, Math.round(24 * scale)) + 'px';
        row.appendChild(lblEl);
        row.appendChild(track);
        row.appendChild(valEl);
        rowsEl.appendChild(row);

        var at = Math.min(clipDur - barDur - 0.08, 0.12 + r * 0.08);
        gsap.set(row, { opacity: 0, x: -16 });
        gsap.set(fill, { scaleX: 0 });
        tl.to(row, { opacity: 1, x: 0, duration: 0.35, ease: 'power2.out' }, Math.max(0.04, at));
        tl.to(fill, { scaleX: 1, duration: barDur, ease: 'power3.out' }, Math.max(0.06, at));
        var decimals = Math.floor(items[r].value) === items[r].value ? 0 : 1;
        ExecKit.countUp(tl, valEl, { from: 0, to: items[r].value, at: Math.max(0.06, at), dur: barDur, decimals: decimals });
      }
    }

    window.__timelines = window.__timelines || {};
    window.__timelines["$ID"] = tl;
  </script>
</template>`,
};
