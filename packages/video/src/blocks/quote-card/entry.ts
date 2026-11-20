import type { BlockDefinition } from '../types.js';

export const QUOTE_CARD_BLOCK: BlockDefinition = {
  meta: {
    id: 'quote-card',
    name: 'Quote Card',
    family: 'brand',
    blurb: 'Editorial pull-quote card with accent mark, staggered copy, and author attribution.',
    defaultMs: 5000,
    minMs: 2000,
    maxMs: 18000,
    aspects: ['16:9', '9:16', '1:1', 'any'],
    scope: 'full',
    params: [
      { key: 'quote', type: 'text', label: 'Quote', default: 'Clarity comes from removing everything that competes with the story.' },
      { key: 'author', type: 'text', label: 'Author', default: 'Elena Rostova, Creative Director' },
      { key: 'accent', type: 'color', label: 'Accent color', default: '#f59e0b' },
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
      align-items: flex-start;
      padding: 9% 10% 10% 10%;
      background: var(--brand-bg, #0b1120);
      color: var(--brand-text, #f8fafc);
    }
    .stage[data-aspect="9:16"] {
      padding: 11% 9% 20% 9%;
    }
    .quote-mark {
      margin-bottom: 20px;
    }
    .quote-copy {
      margin: 0 0 28px 0;
      font-weight: 600;
      line-height: 1.28;
      letter-spacing: -0.02em;
      max-width: 100%;
    }
    .quote-footer {
      display: flex;
      align-items: center;
      gap: 16px;
    }
    .quote-rule {
      width: 44px;
      height: 3px;
      border-radius: 999px;
      background: var(--p-accent, var(--brand-accent, #f59e0b));
    }
    .quote-author {
      margin: 0;
      font-weight: 500;
      color: #94a3b8;
      letter-spacing: 0.01em;
    }
  </style>
  <div id="root" data-composition-id="$ID" data-width="$W" data-height="$H">
    <div id="stage" class="stage" data-aspect="16:9">
      <svg id="quote-mark" class="quote-mark" width="56" height="44" viewBox="0 0 56 44" fill="none">
        <path id="quote-glyph" d="M0 44V24.8C0 10.2 8.4 2.2 23.2 0L25.6 6.8C16.4 9.2 12.6 14.2 12.2 21.6H23.2V44H0ZM30.8 44V24.8C30.8 10.2 39.2 2.2 54 0L56 6.8C47.2 9.2 43.4 14.2 43 21.6H54V44H30.8Z" fill="#f59e0b"/>
      </svg>
      <blockquote id="quote-copy" class="quote-copy">Clarity comes from removing everything that competes with the story.</blockquote>
      <div id="quote-footer" class="quote-footer">
        <div id="quote-rule" class="quote-rule"></div>
        <p id="quote-author" class="quote-author">Elena Rostova, Creative Director</p>
      </div>
    </div>
  </div>
  <script>
    var tl = gsap.timeline({ paused: true });
    var host = document.getElementById('root');
    var stage = document.getElementById('stage');
    var glyph = document.getElementById('quote-glyph');
    var mark = document.getElementById('quote-mark');
    var copyEl = document.getElementById('quote-copy');
    var ruleEl = document.getElementById('quote-rule');
    var authorEl = document.getElementById('quote-author');
    var footerEl = document.getElementById('quote-footer');

    var W = Number((host && host.getAttribute('data-width')) || "$W") || 1920;
    var H = Number((host && host.getAttribute('data-height')) || "$H") || 1080;
    var clipDur = Number((host && host.getAttribute('data-duration')) || 5) || 5;
    var isPortrait = H > W;

    var quoteVal = String(ExecKit.param('quote', 'Clarity comes from removing everything that competes with the story.'));
    var authorVal = String(ExecKit.param('author', 'Elena Rostova, Creative Director'));
    var accentVal = String(ExecKit.param('accent', '#f59e0b'));

    if (stage) {
      stage.setAttribute('data-aspect', isPortrait ? '9:16' : W === H ? '1:1' : '16:9');
      stage.style.padding = Math.round(H * 0.1) + 'px ' + Math.round(W * 0.095) + 'px ' + Math.round(H * (isPortrait ? 0.2 : 0.1)) + 'px';
    }
    var scale = Math.max(0.75, Math.min(W, H) / 1080);
    if (glyph) glyph.setAttribute('fill', accentVal);
    if (ruleEl) ruleEl.style.background = accentVal;
    if (authorEl) {
      authorEl.textContent = authorVal;
      authorEl.style.fontSize = Math.max(17, Math.round(25 * scale)) + 'px';
    }
    if (copyEl) {
      copyEl.textContent = quoteVal;
      ExecKit.fit(copyEl, {
        maxWidth: Math.round(W * 0.8),
        maxHeight: Math.round(H * (isPortrait ? 0.48 : 0.52)),
        min: 24,
        max: Math.round(62 * scale)
      });
    }

    var words = ExecKit.words(copyEl, { mode: 'words' });
    var tweenDur = Math.min(0.45, clipDur * 0.25);
    if (mark) {
      gsap.set(mark, { y: 16, opacity: 0 });
      tl.to(mark, { y: 0, opacity: 1, duration: tweenDur, ease: 'power3.out' }, 0.04);
    }
    var step = words.length > 0 ? Math.min(0.05, 0.7 / words.length) : 0.04;
    for (var i = 0; i < words.length; i += 1) {
      gsap.set(words[i], { y: 18, opacity: 0 });
      var at = Math.min(clipDur - tweenDur - 0.1, 0.1 + i * step);
      tl.to(words[i], { y: 0, opacity: 1, duration: tweenDur, ease: 'power2.out' }, at);
    }
    if (footerEl) {
      gsap.set(footerEl, { y: 14, opacity: 0 });
      var footerAt = Math.min(clipDur - tweenDur - 0.06, 0.28 + words.length * step * 0.6);
      tl.to(footerEl, { y: 0, opacity: 1, duration: tweenDur, ease: 'power3.out' }, footerAt);
    }

    window.__timelines = window.__timelines || {};
    window.__timelines["$ID"] = tl;
  </script>
</template>`,
};
