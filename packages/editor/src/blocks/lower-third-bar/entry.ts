import type { BlockDefinition } from '../types.js';

export const LOWER_THIRD_BAR_BLOCK: BlockDefinition = {
  meta: {
    id: 'lower-third-bar',
    name: 'Lower Third Bar',
    family: 'lower-third',
    blurb: 'Architectural lower-third speaker card with side accent bar, name, and role.',
    defaultMs: 4000,
    minMs: 1500,
    maxMs: 15000,
    aspects: ['16:9', '9:16', '1:1', 'any'],
    scope: 'overlay',
    params: [
      { key: 'name', type: 'text', label: 'Name', default: 'Maya Lin' },
      { key: 'role', type: 'text', label: 'Role', default: 'Principal Product Designer' },
      { key: 'accent', type: 'color', label: 'Accent color', default: '#ff5a1f' },
      { key: 'side', type: 'enum', label: 'Side', default: 'left', options: ['left', 'right'] },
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
    }
    .lt-card {
      position: absolute;
      display: flex;
      align-items: stretch;
      max-width: 82%;
      border-radius: 14px;
      overflow: hidden;
      background: #0f172a;
      border: 1px solid #1e293b;
      box-shadow: 0 16px 40px rgba(2, 6, 23, 0.42);
    }
    .lt-bar {
      width: 10px;
      flex-shrink: 0;
      background: var(--p-accent, var(--brand-accent, #ff5a1f));
    }
    .lt-body {
      display: flex;
      flex-direction: column;
      gap: 6px;
      padding: 18px 28px;
      min-width: 0;
    }
    .lt-name {
      margin: 0;
      font-weight: 700;
      line-height: 1.1;
      letter-spacing: -0.02em;
      color: #f8fafc;
    }
    .lt-role {
      margin: 0;
      font-weight: 500;
      line-height: 1.25;
      letter-spacing: 0.01em;
      color: #94a3b8;
    }
  </style>
  <div id="root" data-composition-id="$ID" data-width="$W" data-height="$H">
    <div id="stage" class="stage" data-aspect="16:9">
      <div id="lt-card" class="lt-card">
        <div id="lt-bar" class="lt-bar"></div>
        <div id="lt-body" class="lt-body">
          <div id="lt-name" class="lt-name">Maya Lin</div>
          <div id="lt-role" class="lt-role">Principal Product Designer</div>
        </div>
      </div>
    </div>
  </div>
  <script>
    var tl = gsap.timeline({ paused: true });
    var host = document.getElementById('root');
    var stage = document.getElementById('stage');
    var card = document.getElementById('lt-card');
    var bar = document.getElementById('lt-bar');
    var bodyEl = document.getElementById('lt-body');
    var nameEl = document.getElementById('lt-name');
    var roleEl = document.getElementById('lt-role');

    var W = Number((host && host.getAttribute('data-width')) || "$W") || 1920;
    var H = Number((host && host.getAttribute('data-height')) || "$H") || 1080;
    var clipDur = Number((host && host.getAttribute('data-duration')) || 4) || 4;
    var isPortrait = H > W;

    var nameVal = String(ExecKit.param('name', 'Maya Lin'));
    var roleVal = String(ExecKit.param('role', 'Principal Product Designer'));
    var accentVal = String(ExecKit.param('accent', '#ff5a1f'));
    var sideVal = String(ExecKit.param('side', 'left'));
    var isRight = sideVal === 'right';

    if (stage) {
      stage.setAttribute('data-aspect', isPortrait ? '9:16' : W === H ? '1:1' : '16:9');
      stage.setAttribute('data-side', sideVal);
    }

    var edgeX = Math.round(W * 0.085);
    var bottomY = Math.round(H * (isPortrait ? 0.2 : 0.11));
    var scale = Math.max(0.75, Math.min(W, H) / 1080);

    if (card) {
      card.style.bottom = bottomY + 'px';
      card.style.left = isRight ? 'auto' : edgeX + 'px';
      card.style.right = isRight ? edgeX + 'px' : 'auto';
      card.style.flexDirection = isRight ? 'row-reverse' : 'row';
    }
    if (bar) {
      bar.style.background = accentVal;
      bar.style.transformOrigin = '50% 0%';
    }
    if (bodyEl) {
      bodyEl.style.textAlign = isRight ? 'right' : 'left';
    }
    if (nameEl) {
      nameEl.textContent = nameVal;
      ExecKit.fit(nameEl, { maxWidth: Math.round(W * 0.68), maxHeight: 72, min: 22, max: Math.round(44 * scale) });
    }
    if (roleEl) {
      roleEl.textContent = roleVal;
      roleEl.style.fontSize = Math.max(15, Math.round(22 * scale)) + 'px';
    }

    var inDur = Math.min(0.45, clipDur * 0.28);
    var slideX = isRight ? 36 : -36;
    if (card) {
      gsap.set(card, { x: slideX, opacity: 0 });
      tl.to(card, { x: 0, opacity: 1, duration: inDur, ease: 'power3.out' }, 0.05);
    }
    if (bar) {
      gsap.set(bar, { scaleY: 0 });
      tl.to(bar, { scaleY: 1, duration: inDur, ease: 'power2.out' }, 0.12);
    }
    if (nameEl) {
      gsap.set(nameEl, { y: 14, opacity: 0 });
      tl.to(nameEl, { y: 0, opacity: 1, duration: inDur, ease: 'power3.out' }, 0.16);
    }
    if (roleEl) {
      gsap.set(roleEl, { y: 12, opacity: 0 });
      tl.to(roleEl, { y: 0, opacity: 1, duration: inDur, ease: 'power3.out' }, 0.22);
    }
    if (card && clipDur >= 1.4) {
      var outDur = 0.3;
      tl.to(card, { y: 12, opacity: 0, duration: outDur, ease: 'power2.in' }, clipDur - outDur - 0.05);
    }

    window.__timelines = window.__timelines || {};
    window.__timelines["$ID"] = tl;
  </script>
</template>`,
};
