// Adapted from HeyGen Hyperframes registry/blocks/app-showcase, Apache-2.0.
import type { BlockDefinition } from '../types.js';

export const INTERFACE_SHOWCASE_BLOCK: BlockDefinition = {
  meta: {
    "id": "interface-showcase",
    "name": "Interface Showcase",
    "family": "ui",
    "blurb": "An editorial product reveal with a dashboard, goal meter and staggered activity bars.",
    "defaultMs": 5500,
    "minMs": 1600,
    "maxMs": 20000,
    "aspects": [
      "16:9",
      "9:16",
      "1:1",
      "any"
    ],
    "scope": "full",
    "params": [
      {
        "key": "headline",
        "type": "text",
        "label": "Headline",
        "default": "Make progress visible."
      },
      {
        "key": "kicker",
        "type": "text",
        "label": "Eyebrow",
        "default": "WORKSPACE ANALYTICS"
      },
      {
        "key": "detail",
        "type": "text",
        "label": "Description",
        "default": "See the work your team is moving forward."
      },
      {
        "key": "product",
        "type": "text",
        "label": "Product name",
        "default": "Northstar Studio"
      },
      {
        "key": "metric",
        "type": "number",
        "label": "Goal progress (%)",
        "default": 67,
        "min": 1,
        "max": 100
      },
      {
        "key": "activities",
        "type": "text",
        "label": "Activity (label | %, one per line)",
        "default": "Planning | 75\nIn production | 50\nDelivered | 90"
      },
      {
        "key": "accent",
        "type": "color",
        "label": "Accent color",
        "default": "#b7f576"
      }
    ],
    "assets": [],
    "origin": "hyperframes:app-showcase",
    "license": "Apache-2.0",
    "previewPending": false
  },
  html: `<template>
  <style>
    #root { position:absolute; inset:0; overflow:hidden; container-type:size; background: #101620; color:#edf1f9; font-family:var(--brand-font,Inter,sans-serif); }
    #root * { box-sizing:border-box; }
    .stage { position:absolute; inset:0; display:grid; grid-template-columns: 0.74fr 1.26fr; align-items:center; gap:4cqw; padding:7cqh 7cqw; }
    .intro { min-width:0; }
    .kicker { margin:0 0 2cqh; color:var(--p-accent,#b7f576); font-size:min(1.5cqw,2.2cqh); font-weight:700; letter-spacing:.18em; text-transform:uppercase; }
    .headline { margin:0; font-size:min(6cqw,9cqh); line-height:.99; letter-spacing:-.068em; overflow-wrap:anywhere; }
    .detail { margin:2.5cqh 0 0; color:#a4b1c8; font-size:min(1.6cqw,2.55cqh); line-height:1.45; overflow-wrap:anywhere; }
    .display { min-width:0; border:1px solid #48566b; border-radius:2.4cqh; overflow:hidden; background:#101721; box-shadow:0 1cqh 2.1cqh #070a10; }
    .window { display:flex; align-items:center; gap:.7cqh; height:6cqh; padding:0 2.5cqh; border-bottom:1px solid #35404f; }
    .window i { width:.72cqh; height:.72cqh; border-radius:50%; background:#5d6a7b; }
    .window span { margin-left:auto; color:#a4b1c8; font-size:min(1.3cqw,1.7cqh); letter-spacing:.08em; text-transform:uppercase; }
    .dashboard { display:grid; grid-template-columns:1fr 1.35fr; gap:1.25cqh; padding:1.6cqh; }
    .card { position:relative; display:flex; min-width:0; flex-direction:column; justify-content:center; min-height:24cqh; padding:1.6cqh; border:1px solid #2f3947; border-radius:1.45cqh; background:#1a2431; }
    .card p { margin:0; color:#a4b1c8; font-weight:600; font-size:min(1.35cqw,1.85cqh); }
    .meter { width:12cqh; max-width:100%; align-self:center; margin:1.5cqh 0 .25cqh; overflow:visible; }
    .ring-track { fill:none; stroke:#364354; stroke-width:8; }
    .ring-fill { fill:none; stroke:var(--p-accent,#b7f576); stroke-width:8; stroke-linecap:round; stroke-dasharray:100; stroke-dashoffset:100; }
    .ring-value { fill:#edf1f9; font:800 21px Inter,sans-serif; }
    .graph { width:100%; margin-top:1.8cqh; overflow:visible; }
    .guide { stroke:#334152; stroke-width:1; }
    .graph-line { fill:none; stroke:var(--p-accent,#b7f576); stroke-width:3; stroke-linecap:round; stroke-dasharray:100; stroke-dashoffset:100; }
    .graph-area { fill:var(--p-accent,#b7f576); opacity:0; }
    .graph-dot { fill:var(--p-accent,#b7f576); opacity:0; }
    .activity { grid-column:1/-1; display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); min-height:0; gap:1.45cqh; }
    .activity p { overflow-wrap:anywhere; }
    .activity-shell { height:.8cqh; margin-top:1cqh; border-radius:1cqh; background:#364354; }
    .activity-value { width:0; height:100%; border-radius:inherit; background:var(--p-accent,#b7f576); }
    .stage[data-aspect="9:16"], .stage[data-aspect="1:1"] { grid-template-columns:1fr; align-content:center; gap:4cqh; }
    .stage[data-aspect="9:16"] .headline { font-size:10cqw; }
    .stage[data-aspect="9:16"] .detail { font-size:3cqw; }
    .stage[data-aspect="9:16"] .kicker, .stage[data-aspect="9:16"] .card p { font-size:2.5cqw; }
    .stage[data-aspect="9:16"] .card { min-height:15cqh; }
    .stage[data-aspect="9:16"] .activity { min-height:0; }
  </style>
  <div id="root" data-composition-id="$ID" data-width="$W" data-height="$H">
    <div id="stage" class="stage" data-aspect="16:9">
      <header id="intro" class="intro">
        <p id="kicker" class="kicker"></p>
        <h1 id="headline" class="headline"></h1>
        <p id="detail" class="detail"></p>
      </header>
      <section id="display" class="display">
        <div class="window"><i></i><i></i><i></i><span id="app-name"></span></div>
        <div class="dashboard">
          <div class="card">
            <p>Goal progress</p>
            <svg class="meter" viewBox="0 0 120 120" aria-hidden="true">
              <circle class="ring-track" cx="60" cy="60" r="50"/>
              <circle id="ring" class="ring-fill" cx="60" cy="60" r="50" pathLength="100" transform="rotate(-90 60 60)"/>
              <text id="metric" class="ring-value" x="60" y="68" text-anchor="middle"></text>
            </svg>
          </div>
          <div class="card">
            <p>Weekly activity</p>
            <svg class="graph" viewBox="0 0 280 116" aria-hidden="true">
              <path class="guide" d="M0 28H280M0 56H280M0 84H280M0 112H280"/>
              <path id="graph-area" class="graph-area" d="M4 103L49 83L95 90L141 59L187 67L233 30L276 14V112H4Z"/>
              <path id="graph-line" class="graph-line" pathLength="100" d="M4 103L49 83L95 90L141 59L187 67L233 30L276 14"/>
              <circle class="graph-dot" cx="49" cy="83" r="4"/><circle class="graph-dot" cx="141" cy="59" r="4"/><circle class="graph-dot" cx="233" cy="30" r="4"/><circle class="graph-dot" cx="276" cy="14" r="4"/>
            </svg>
          </div>
          <div class="card activity">
            <div><p class="activity-label"></p><div class="activity-shell"><div class="activity-value"></div></div></div>
            <div><p class="activity-label"></p><div class="activity-shell"><div class="activity-value"></div></div></div>
            <div><p class="activity-label"></p><div class="activity-shell"><div class="activity-value"></div></div></div>
          </div>
        </div>
      </section>
    </div>
  </div>
  <script>
    var root = document.getElementById('root');
    var scale = (Number(root.getAttribute('data-duration')) || 5.5) / 5.5;
    var tl = gsap.timeline({ paused: true });
    var headline = String(ExecKit.param('headline', 'Make progress visible.'));
    var kicker = String(ExecKit.param('kicker', 'WORKSPACE ANALYTICS'));
    var detail = String(ExecKit.param('detail', 'See the work your team is moving forward.'));
    var appName = String(ExecKit.param('product', 'Northstar Studio'));
    var accent = String(ExecKit.param('accent', '#b7f576'));
    var metric = Math.round(Number(ExecKit.param('metric', 67)));
    var activities = String(ExecKit.param('activities', 'Planning | 75\\nIn production | 50\\nDelivered | 90')).split('\\n');
    document.getElementById('headline').textContent = headline;
    document.getElementById('kicker').textContent = kicker;
    document.getElementById('detail').textContent = detail;
    document.getElementById('app-name').textContent = appName;
    document.getElementById('metric').textContent = metric + '%';
    root.style.setProperty('--p-accent', accent);
    var labels = root.querySelectorAll('.activity-label');
    var bars = root.querySelectorAll('.activity-value');
    var graphLine = document.getElementById('graph-line');
    var dots = root.querySelectorAll('.graph-dot');

    tl.from(document.getElementById('intro'), { x: -48, y: 22, opacity: 0, duration: 0.85 * scale, ease: 'power3.out' }, 0.16 * scale);
    tl.from(document.getElementById('display'), { x: 74, y: 54, scale: 0.91, rotate: -3.5, opacity: 0, duration: 1.22 * scale, ease: 'expo.out' }, 0.34 * scale);
    tl.to(document.getElementById('ring'), { strokeDashoffset: 100 - metric, duration: 1.2 * scale, ease: 'circ.out' }, 1.8 * scale);
    for (var i = 0; i < bars.length; i++) {
      var parts = (activities[i] || '').split('|');
      var score = Math.max(0, Math.min(100, Number(parts[1]) || 0));
      labels[i].textContent = (parts[0] || '').trim();
      bars[i].setAttribute('data-value', score);
      tl.to(bars[i], { width: score + '%', duration: 0.8 * scale, ease: 'power3.out' }, (2.1 + i * 0.2) * scale);
    }
    tl.to(graphLine, { strokeDashoffset: 0, duration: 1.4 * scale, ease: 'sine.inOut' }, 2 * scale);
    tl.to(document.getElementById('graph-area'), { opacity: 0.15, duration: 0.8 * scale, ease: 'power1.out' }, 2.6 * scale);
    tl.to(dots, { opacity: 1, scale: 1, duration: 0.3 * scale, ease: 'back.out(2)', stagger: { each: 0.06 * scale, ease: 'power2.in' } }, 3 * scale);
    tl.to(document.getElementById('stage'), { scale: 1.02, duration: 3.5 * scale, ease: 'sine.inOut' }, 2 * scale);
    tl.to(graphLine, { opacity: 0.65, duration: 0.6 * scale, ease: 'sine.inOut' }, 4.05 * scale);
    tl.to(graphLine, { opacity: 1, duration: 0.6 * scale, ease: 'sine.inOut' }, 4.65 * scale);
    window.__timelines = window.__timelines || {};
    window.__timelines["$ID"] = tl;
  </script>
</template>`,
};
