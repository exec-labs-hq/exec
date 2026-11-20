import type { BlockDefinition } from '../types.js';

export const END_CARD_BLOCK: BlockDefinition = {
  meta: {
    id: 'end-card',
    name: 'End Card',
    family: 'brand',
    blurb: 'Closing brand call-to-action card with logo, headline, button pill, and URL.',
    defaultMs: 4000,
    minMs: 1800,
    maxMs: 15000,
    aspects: ['16:9', '9:16', '1:1', 'any'],
    scope: 'full',
    params: [
      { key: 'headline', type: 'text', label: 'Headline', default: 'Ready to build faster?' },
      { key: 'cta', type: 'text', label: 'Call to action', default: 'Start free today' },
      { key: 'url', type: 'text', label: 'Display URL', default: 'exec.app' },
      { key: 'logo', type: 'image', label: 'Logo image', default: '' },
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
      align-items: center;
      justify-content: center;
      gap: 24px;
      padding: 9% 8.5% 10% 8.5%;
      background: var(--brand-bg, #0b0f19);
      color: var(--brand-text, #f8fafc);
      text-align: center;
    }
    .stage[data-aspect="9:16"] {
      padding: 10% 8.5% 20% 8.5%;
    }
    .end-logo-wrap {
      display: flex;
      align-items: center;
      justify-content: center;
      height: 64px;
    }
    .end-logo-img {
      max-height: 64px;
      max-width: 200px;
      object-fit: contain;
      display: none;
    }
    .end-logo-mark {
      width: 44px;
      height: 44px;
      border-radius: 12px;
      background: var(--brand-accent, var(--brand-primary, #ff5a1f));
    }
    .end-headline {
      margin: 0;
      font-weight: 800;
      line-height: 1.08;
      letter-spacing: -0.03em;
      max-width: 100%;
    }
    .end-cta {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      padding: 18px 40px;
      border-radius: 999px;
      background: var(--brand-accent, var(--brand-primary, #ff5a1f));
      color: #ffffff;
      font-weight: 700;
      letter-spacing: -0.01em;
    }
    .end-url {
      margin: 0;
      font-weight: 600;
      color: #94a3b8;
      letter-spacing: 0.02em;
    }
  </style>
  <div id="root" data-composition-id="$ID" data-width="$W" data-height="$H">
    <div id="stage" class="stage" data-aspect="16:9">
      <div id="end-logo-wrap" class="end-logo-wrap">
        <img id="end-logo-img" class="end-logo-img" alt="" />
        <div id="end-logo-mark" class="end-logo-mark"></div>
      </div>
      <h1 id="end-headline" class="end-headline">Ready to build faster?</h1>
      <div id="end-cta" class="end-cta">Start free today</div>
      <p id="end-url" class="end-url">exec.app</p>
    </div>
  </div>
  <script>
    var tl = gsap.timeline({ paused: true });
    var host = document.getElementById('root');
    var stage = document.getElementById('stage');
    var logoWrap = document.getElementById('end-logo-wrap');
    var logoImg = document.getElementById('end-logo-img');
    var logoMark = document.getElementById('end-logo-mark');
    var headlineEl = document.getElementById('end-headline');
    var ctaEl = document.getElementById('end-cta');
    var urlEl = document.getElementById('end-url');

    var W = Number((host && host.getAttribute('data-width')) || "$W") || 1920;
    var H = Number((host && host.getAttribute('data-height')) || "$H") || 1080;
    var clipDur = Number((host && host.getAttribute('data-duration')) || 4) || 4;
    var isPortrait = H > W;

    var headlineVal = String(ExecKit.param('headline', 'Ready to build faster?'));
    var ctaVal = String(ExecKit.param('cta', 'Start free today'));
    var urlVal = String(ExecKit.param('url', 'exec.app'));
    var logoVal = String(ExecKit.param('logo', '')).trim();

    if (stage) {
      stage.setAttribute('data-aspect', isPortrait ? '9:16' : W === H ? '1:1' : '16:9');
      stage.style.padding = Math.round(H * 0.09) + 'px ' + Math.round(W * 0.085) + 'px ' + Math.round(H * (isPortrait ? 0.2 : 0.1)) + 'px';
    }
    var scale = Math.max(0.75, Math.min(W, H) / 1080);

    if (logoVal.length > 0 && logoImg) {
      logoImg.setAttribute('src', logoVal);
      logoImg.style.display = 'block';
      if (logoMark) logoMark.style.display = 'none';
    } else if (logoImg) {
      logoImg.removeAttribute('src');
      logoImg.style.display = 'none';
      if (logoMark) logoMark.style.display = 'block';
    }
    if (headlineEl) {
      headlineEl.textContent = headlineVal;
      ExecKit.fit(headlineEl, { maxWidth: Math.round(W * 0.8), maxHeight: Math.round(H * 0.34), min: 28, max: Math.round(80 * scale) });
    }
    if (ctaEl) {
      ctaEl.textContent = ctaVal;
      ctaEl.style.fontSize = Math.max(18, Math.round(28 * scale)) + 'px';
    }
    if (urlEl) {
      urlEl.textContent = urlVal;
      urlEl.style.fontSize = Math.max(16, Math.round(22 * scale)) + 'px';
    }

    var inDur = Math.min(0.45, clipDur * 0.28);
    var parts = [logoWrap, headlineEl, ctaEl, urlEl];
    for (var i = 0; i < parts.length; i += 1) {
      var el = parts[i];
      if (!el) continue;
      gsap.set(el, { y: 24, opacity: 0 });
      var at = Math.min(clipDur - inDur - 0.08, 0.05 + i * 0.1);
      tl.to(el, { y: 0, opacity: 1, duration: inDur, ease: 'power3.out' }, at);
    }

    window.__timelines = window.__timelines || {};
    window.__timelines["$ID"] = tl;
  </script>
</template>`,
};
