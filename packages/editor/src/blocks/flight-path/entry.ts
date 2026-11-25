// Adapted from HeyGen Hyperframes registry/blocks/nyc-paris-flight, Apache-2.0.
import type { BlockDefinition } from '../types.js';

export const FLIGHT_PATH_BLOCK: BlockDefinition = {
  meta: {
    "id": "flight-path",
    "name": "Flight Path",
    "family": "overlay",
    "blurb": "A drawn route, a tracking aircraft and a pulsing arrival on an illustrated map.",
    "defaultMs": 6000,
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
        "key": "origin",
        "type": "text",
        "label": "Departure",
        "default": "New York"
      },
      {
        "key": "destination",
        "type": "text",
        "label": "Destination",
        "default": "Paris"
      },
      {
        "key": "caption",
        "type": "text",
        "label": "Eyebrow",
        "default": "TRANSATLANTIC"
      },
      {
        "key": "distance",
        "type": "text",
        "label": "Distance label",
        "default": "5,837 km"
      },
      {
        "key": "arrival",
        "type": "text",
        "label": "Arrival badge",
        "default": "ARRIVED"
      },
      {
        "key": "arc",
        "type": "number",
        "label": "Route arc",
        "default": 108,
        "min": 20,
        "max": 160
      },
      {
        "key": "accent",
        "type": "color",
        "label": "Route color",
        "default": "#f0d094"
      }
    ],
    "assets": [],
    "origin": "hyperframes:nyc-paris-flight",
    "license": "Apache-2.0",
    "previewPending": false
  },
  html: `<template>
  <style>
    #root { position:absolute; inset:0; overflow:hidden; container-type:size; color:#f8f8f1; font-family:var(--brand-font,Inter,sans-serif); background:#102323; }
    .stage { position:absolute; inset:0; display:grid; place-content:center; justify-items:center; grid-template-columns:min(86cqw,149cqh); }
    .map { width:100%; overflow:visible; }
    .land { fill:#274a41; stroke:#42695c; stroke-width:1.5; }
    .grid { fill:none; stroke:#557063; stroke-width:.6; opacity:.46; }
    .route-ghost,.route-glow,.route-path { fill:none; stroke:var(--p-accent,#f0d094); stroke-linecap:round; }
    .route-ghost { opacity:.33; stroke-dasharray:3 6; stroke-width:1.5; }
    .route-glow { opacity:.17; stroke-width:15; stroke-dasharray:100; stroke-dashoffset:100; }
    .route-path { stroke-width:3; stroke-dasharray:100; stroke-dashoffset:100; }
    .pin-ring { fill:#142722; stroke:var(--p-accent,#f0d094); stroke-width:2; }
    .pin-fill, .aircraft { fill:var(--p-accent,#f0d094); }
    .location { fill:#f8f8f1; font-size:21px; font-weight:750; }
    .coordinates { fill:#a6bcaa; font-size:11px; letter-spacing:2px; }
    .pulse { fill:none; stroke:var(--p-accent,#f0d094); stroke-width:3; opacity:0; }
    .titles { justify-self:start; z-index:1; min-width:0; width:100%; margin:0 0 2cqh; }
    .eyebrow { margin:0 0 1.1cqh; color:var(--p-accent,#f0d094); font-size:min(1.5cqw,2.45cqh); letter-spacing:.16em; font-weight:700; overflow-wrap:anywhere; }
    .headline { margin:0; font-size:min(5.1cqw,8.25cqh); line-height:.97; letter-spacing:-.053em; overflow-wrap:anywhere; }
    .route-meta { align-self:end; justify-self:stretch; display:flex; justify-content:space-between; gap:2cqw; margin:.85cqh 0 0; color:#bfccc4; font-size:min(1.65cqw,2.5cqh); overflow-wrap:anywhere; }
    .arrival { color:var(--p-accent,#f0d094); font-weight:750; opacity:0; }
    .stage[data-aspect="9:16"] { gap:3cqh; }
    .stage[data-aspect="9:16"] .headline { font-size:9.4cqw; }
    .stage[data-aspect="9:16"] .eyebrow, .stage[data-aspect="9:16"] .route-meta { font-size:3.2cqw; }
  </style>
  <div id="root" data-composition-id="$ID" data-width="$W" data-height="$H">
    <div id="stage" class="stage" data-aspect="16:9">
      <header id="titles" class="titles"><p id="eyebrow" class="eyebrow"></p><h1 id="headline" class="headline"></h1></header>
      <svg id="map" class="map" viewBox="0 0 870 320" aria-hidden="true">
        <path class="grid" d="M1 1H869V319H1ZM1 54H869M1 108H869M1 162H869M1 216H869M1 270H869M108 1V319M217 1V319M326 1V319M435 1V319M544 1V319M653 1V319M762 1V319"/>
        <path class="land" d="M1 2H183L210 20L229 27L253 57L242 66L251 77L230 92L252 106L228 127L192 134L183 159L160 171L159 188L126 204L117 223L85 222L70 210L47 212L26 196L1 196Z"/>
        <path class="land" d="M44 218L80 230L112 229L134 247L119 269L101 275L81 318H33L29 295L48 276L52 254Z"/>
        <path class="land" d="M620 1H869V189L831 191L813 182L780 198L767 186L730 196L706 182L690 187L678 167L659 167L652 152L624 153L610 142L597 144L584 124L594 115L583 99L599 90L593 73L615 58L606 39Z"/>
        <path class="land" d="M659 182L686 184L711 204L751 211L762 226L739 241L725 273L708 288L688 319L648 317L622 299L609 273L611 251L598 236L618 210Z"/>
        <path class="land" d="M277 24L297 10L326 16L348 32L340 51L321 64L289 48ZM522 91L534 85L550 101L550 118L539 126L530 115Z"/>
        <path id="ghost" class="route-ghost" />
        <path id="glow" class="route-glow" pathLength="100" />
        <path id="route" class="route-path" pathLength="100" />
        <g id="start-pin" transform="translate(192 134)">
          <circle r="10" class="pin-ring"/><circle r="3" class="pin-fill"/>
          <text id="origin" class="location" x="15" y="52"></text><text class="coordinates" x="15" y="70">DEPARTURE</text>
        </g>
        <g id="end-pin" transform="translate(623 151)">
          <circle r="10" class="pin-ring"/><circle r="3" class="pin-fill"/>
          <text id="destination" class="location" x="15" y="48"></text><text class="coordinates" x="15" y="66">DESTINATION</text>
        </g>
        <circle id="pulse" class="pulse" cx="623" cy="151" r="12"/>
        <g id="plane"><path id="plane-core" class="aircraft" d="M18 0L-13 -10L-9 -3L-16 0L-9 3L-13 10Z"/></g>
      </svg>
      <div class="route-meta"><span id="distance"></span><span id="arrival" class="arrival"></span></div>
    </div>
  </div>
  <script>
    var root = document.getElementById('root');
    var scale = (Number(root.getAttribute('data-duration')) || 6) / 6;
    var tl = gsap.timeline({ paused: true, defaults: { overwrite: 'auto' } });
    var origin = String(ExecKit.param('origin', 'New York'));
    var destination = String(ExecKit.param('destination', 'Paris'));
    var caption = String(ExecKit.param('caption', 'TRANSATLANTIC'));
    var distance = String(ExecKit.param('distance', '5,837 km'));
    var arrival = String(ExecKit.param('arrival', 'ARRIVED'));
    var lift = Number(ExecKit.param('arc', 108));
    var accent = String(ExecKit.param('accent', '#f0d094'));
    document.getElementById('headline').textContent = origin + ' to ' + destination;
    document.getElementById('origin').textContent = origin;
    document.getElementById('destination').textContent = destination;
    document.getElementById('eyebrow').textContent = caption;
    document.getElementById('distance').textContent = distance;
    document.getElementById('arrival').textContent = arrival;
    root.style.setProperty('--p-accent', accent);
    var route = document.getElementById('route');
    var glow = document.getElementById('glow');
    var path = 'M192 134 C313 ' + (134 - lift) + ' 502 ' + (151 - lift) + ' 623 151';
    document.getElementById('ghost').setAttribute('d', path);
    route.setAttribute('d', path);
    glow.setAttribute('d', path);
    var map = document.getElementById('map');
    var plane = document.getElementById('plane');
    var planeCore = document.getElementById('plane-core');

    tl.from(map, { scale: 1.1, x: -38, y: 20, opacity: 0.94, duration: 1.05 * scale, ease: 'power2.out' }, 0.16 * scale);
    tl.from(document.getElementById('titles'), { y: 28, scale: 0.97, opacity: 0, duration: 0.52 * scale, ease: 'expo.out' }, 0.24 * scale);
    tl.from(document.getElementById('start-pin'), { scale: 0.62, opacity: 0, transformOrigin: '0 0', duration: 0.34 * scale, ease: 'back.out(2.8)' }, 0.7 * scale);
    tl.from(document.getElementById('end-pin'), { scale: 0.62, opacity: 0, transformOrigin: '0 0', duration: 0.34 * scale, ease: 'elastic.out(1,0.5)' }, 0.86 * scale);
    gsap.set(plane, { x: 192, y: 134, rotate: -30, opacity: 0 });
    tl.to(plane, { opacity: 1, duration: 0.24 * scale, ease: 'power2.out' }, 1.08 * scale);
    tl.to(glow, { strokeDashoffset: 0, duration: 3.1 * scale, ease: 'sine.inOut' }, 1.16 * scale);
    tl.to(route, { strokeDashoffset: 0, duration: 3.05 * scale, ease: 'sine.inOut' }, 1.2 * scale);
    var segments = 28;
    for (var step = 1; step <= segments; step++) {
      var t = (1 - Math.cos(Math.PI * step / segments)) / 2;
      var u = 1 - t;
      var x = u * u * u * 192 + 3 * u * u * t * 313 + 3 * u * t * t * 502 + t * t * t * 623;
      var y = u * u * u * 134 + 3 * u * u * t * (134 - lift) + 3 * u * t * t * (151 - lift) + t * t * t * 151;
      var dx = 363 * u * u + 1134 * u * t + 363 * t * t;
      var dy = -3 * lift * u * u + 102 * u * t + 3 * lift * t * t;
      tl.to(plane, { x: x, y: y, rotate: Math.atan2(dy, dx) * 180 / Math.PI, duration: 3.15 * scale / segments, ease: 'none' }, (1.17 + 3.15 * (step - 1) / segments) * scale);
    }
    var pulse = document.getElementById('pulse');
    tl.fromTo(pulse, { scale: 0.52, opacity: 0.8 }, { scale: 2.3, opacity: 0, transformOrigin: 'center', duration: 0.8 * scale, ease: 'power3.out' }, 4.12 * scale);
    tl.to(planeCore, { scale: 1.23, duration: 0.16 * scale, ease: 'back.out(3)' }, 4.45 * scale);
    tl.to(planeCore, { scale: 1, duration: 0.22 * scale, ease: 'elastic.out(1,0.45)' }, 4.61 * scale);
    tl.to(document.getElementById('arrival'), { y: 0, opacity: 1, duration: 0.28 * scale, ease: 'back.out(2.4)' }, 4.66 * scale);
    window.__timelines = window.__timelines || {};
    window.__timelines["$ID"] = tl;
  </script>
</template>`,
};
