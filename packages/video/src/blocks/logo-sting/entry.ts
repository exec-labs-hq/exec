import type { BlockDefinition } from '../types.js';

export const LOGO_STING_BLOCK: BlockDefinition = {
  meta: {
    id: 'logo-sting',
    name: 'Logo Sting',
    family: 'brand',
    blurb: 'Brand logo sting with precision SVG ring draw-on and centered mark or logo image.',
    defaultMs: 2500,
    minMs: 1200,
    maxMs: 8000,
    aspects: ['16:9', '9:16', '1:1', 'any'],
    scope: 'full',
    params: [
      { key: 'logo', type: 'image', label: 'Logo image', default: '' },
      { key: 'bg', type: 'color', label: 'Background', default: '#0b0f19' },
      { key: 'accent', type: 'color', label: 'Accent color', default: '#ff5a1f' },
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
      align-items: center;
      justify-content: center;
      padding: 9% 8.5% 10% 8.5%;
      background: var(--p-bg, var(--brand-bg, #0b0f19));
    }
    .stage[data-aspect="9:16"] {
      padding: 10% 8.5% 20% 8.5%;
    }
    .sting-emblem {
      position: relative;
      display: flex;
      align-items: center;
      justify-content: center;
      width: 220px;
      height: 220px;
    }
    .sting-svg {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
    }
    .logo-img {
      position: relative;
      max-width: 58%;
      max-height: 58%;
      object-fit: contain;
      display: none;
    }
    .logo-mark {
      position: relative;
      width: 68px;
      height: 68px;
      border-radius: 18px;
      background: var(--p-accent, var(--brand-accent, #ff5a1f));
      transform: rotate(45deg);
    }
  </style>
  <div id="root" data-composition-id="$ID" data-width="$W" data-height="$H">
    <div id="stage" class="stage" data-aspect="16:9">
      <div id="sting-emblem" class="sting-emblem">
        <svg class="sting-svg" viewBox="0 0 220 220" fill="none">
          <circle cx="110" cy="110" r="96" stroke="#1e293b" stroke-width="3"/>
          <circle id="sting-ring" cx="110" cy="110" r="96" data-length="604" stroke="#ff5a1f" stroke-width="4" stroke-linecap="round"/>
        </svg>
        <img id="logo-img" class="logo-img" alt="" />
        <div id="logo-mark" class="logo-mark"></div>
      </div>
    </div>
  </div>
  <script>
    var tl = gsap.timeline({ paused: true });
    var host = document.getElementById('root');
    var stage = document.getElementById('stage');
    var emblem = document.getElementById('sting-emblem');
    var ring = document.getElementById('sting-ring');
    var logoImg = document.getElementById('logo-img');
    var logoMark = document.getElementById('logo-mark');

    var W = Number((host && host.getAttribute('data-width')) || "$W") || 1920;
    var H = Number((host && host.getAttribute('data-height')) || "$H") || 1080;
    var clipDur = Number((host && host.getAttribute('data-duration')) || 2.5) || 2.5;
    var isPortrait = H > W;

    var logoVal = String(ExecKit.param('logo', '')).trim();
    var bgVal = String(ExecKit.param('bg', '#0b0f19'));
    var accentVal = String(ExecKit.param('accent', '#ff5a1f'));

    if (stage) {
      stage.setAttribute('data-aspect', isPortrait ? '9:16' : W === H ? '1:1' : '16:9');
      stage.style.background = bgVal;
      stage.style.padding = Math.round(H * 0.09) + 'px ' + Math.round(W * 0.085) + 'px ' + Math.round(H * (isPortrait ? 0.2 : 0.1)) + 'px';
    }
    var sizePx = Math.max(160, Math.round(Math.min(W, H) * 0.24));
    if (emblem) {
      emblem.style.width = sizePx + 'px';
      emblem.style.height = sizePx + 'px';
    }
    if (ring) ring.setAttribute('stroke', accentVal);
    if (logoMark) logoMark.style.background = accentVal;

    var centerEl = logoMark;
    if (logoVal.length > 0 && logoImg) {
      logoImg.setAttribute('src', logoVal);
      logoImg.style.display = 'block';
      if (logoMark) logoMark.style.display = 'none';
      centerEl = logoImg;
    } else if (logoImg) {
      logoImg.removeAttribute('src');
      logoImg.style.display = 'none';
      if (logoMark) logoMark.style.display = 'block';
    }

    var drawDur = Math.min(0.75, clipDur * 0.52);
    var popDur = Math.min(0.5, clipDur * 0.4);
    ExecKit.draw(tl, ring, { at: 0.04, dur: drawDur, ease: 'power2.inOut' });
    if (emblem) {
      gsap.set(emblem, { scale: 0.84, opacity: 0 });
      tl.to(emblem, { scale: 1, opacity: 1, duration: popDur, ease: 'power3.out' }, 0.04);
    }
    if (centerEl) {
      gsap.set(centerEl, { scale: 0.65, opacity: 0 });
      tl.to(centerEl, { scale: 1, opacity: 1, duration: popDur, ease: 'back.out(1.5)' }, 0.14);
    }

    window.__timelines = window.__timelines || {};
    window.__timelines["$ID"] = tl;
  </script>
</template>`,
};
