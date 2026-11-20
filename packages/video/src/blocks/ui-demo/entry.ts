import type { BlockDefinition } from '../types.js';

const DEFAULT_STEPS = JSON.stringify([
  { t: 0.3, do: 'move', to: { name: 'Email' }, dur: 0.5 },
  { t: 0.9, do: 'type', into: { name: 'Email' }, text: 'team@exec.app', cps: 18 },
  { t: 2.0, do: 'move', to: { name: 'CTA' }, dur: 0.45 },
  { t: 2.5, do: 'click', on: { name: 'CTA' } },
  { t: 2.9, do: 'highlight', on: { name: 'Metric' }, dur: 0.9 },
]);

export const UI_DEMO_BLOCK: BlockDefinition = {
  meta: {
    id: 'ui-demo',
    name: 'UI Demo',
    family: 'ui',
    blurb: 'Interactive canvas frame showcase with deterministic cursor, typing, scroll, zoom, and highlights.',
    defaultMs: 8000,
    minMs: 2000,
    maxMs: 30000,
    aspects: ['16:9', '9:16', '1:1', 'any'],
    scope: 'full',
    params: [
      { key: 'frame', type: 'image', label: 'Screen frame', default: '' },
      { key: 'steps', type: 'text', label: 'Demo steps (JSON)', default: DEFAULT_STEPS },
      { key: 'cursor', type: 'enum', label: 'Cursor style', default: 'arrow', options: ['arrow', 'dot', 'hand'] },
      { key: 'zoom', type: 'number', label: 'Base zoom', default: 1, min: 0.5, max: 2.5 },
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
      padding: 8.5% 8.5% 10% 8.5%;
      background: var(--brand-bg, #0b1120);
    }
    .stage[data-aspect="9:16"] {
      padding: 10% 8.5% 20% 8.5%;
    }
    .demo-zoom-frame {
      width: 100%;
      height: 100%;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .demo-window {
      width: 100%;
      height: 100%;
      border-radius: 18px;
      overflow: hidden;
      background: #0f172a;
      border: 1px solid #334155;
      box-shadow: 0 28px 64px rgba(2, 6, 23, 0.55);
      display: flex;
      flex-direction: column;
    }
    .demo-chrome {
      height: 36px;
      padding: 0 16px;
      display: flex;
      align-items: center;
      gap: 8px;
      background: #1e293b;
      flex-shrink: 0;
    }
    .demo-dot {
      width: 10px;
      height: 10px;
      border-radius: 999px;
      background: #475569;
    }
    .screen-viewport {
      position: relative;
      flex: 1;
      overflow: hidden;
      background: #0f172a;
    }
    .screen-stage {
      position: relative;
      width: 100%;
      height: 100%;
    }
    .screen-img {
      width: 100%;
      height: 100%;
      object-fit: contain;
      display: none;
    }
    .screen-markup {
      width: 100%;
      height: 100%;
      display: none;
    }
    .screen-fallback {
      padding: 36px;
      display: flex;
      flex-direction: column;
      gap: 20px;
      color: #f8fafc;
    }
    .fb-input {
      padding: 14px 18px;
      border-radius: 10px;
      background: #1e293b;
      border: 1px solid #334155;
      color: #f8fafc;
      min-height: 48px;
    }
    .fb-row {
      display: flex;
      align-items: center;
      gap: 16px;
    }
    .fb-btn {
      padding: 14px 26px;
      border-radius: 10px;
      background: var(--brand-accent, var(--brand-primary, #3b82f6));
      color: #ffffff;
      font-weight: 700;
    }
    .fb-metric {
      padding: 14px 22px;
      border-radius: 10px;
      background: #1e293b;
      color: #38bdf8;
      font-weight: 700;
    }
  </style>
  <div id="root" data-composition-id="$ID" data-width="$W" data-height="$H">
    <div id="stage" class="stage" data-aspect="16:9">
      <div id="demo-zoom-frame" class="demo-zoom-frame">
        <div id="demo-window" class="demo-window">
          <div class="demo-chrome">
            <span class="demo-dot"></span>
            <span class="demo-dot"></span>
            <span class="demo-dot"></span>
          </div>
          <div class="screen-viewport">
            <div id="screen-stage" class="screen-stage">
              <img id="screen-img" class="screen-img" alt="" />
              <div id="screen-markup" class="screen-markup"></div>
              <div id="screen-fallback" class="screen-fallback">
                <div class="fb-input" data-name="Email">Enter workspace email</div>
                <div class="fb-row">
                  <div class="fb-btn" data-name="CTA">Launch Workspace</div>
                  <div class="fb-metric" data-name="Metric">99.98% Uptime</div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
  <script>
    var tl = gsap.timeline({ paused: true });
    var host = document.getElementById('root');
    var stage = document.getElementById('stage');
    var zoomFrame = document.getElementById('demo-zoom-frame');
    var winEl = document.getElementById('demo-window');
    var screenStage = document.getElementById('screen-stage');
    var screenImg = document.getElementById('screen-img');
    var screenMarkup = document.getElementById('screen-markup');
    var screenFallback = document.getElementById('screen-fallback');

    var W = Number((host && host.getAttribute('data-width')) || "$W") || 1920;
    var H = Number((host && host.getAttribute('data-height')) || "$H") || 1080;
    var clipDur = Number((host && host.getAttribute('data-duration')) || 8) || 8;
    var isPortrait = H > W;

    var frameVal = String(ExecKit.param('frame', '')).trim();
    var stepsRaw = String(ExecKit.param('steps', '[]'));
    var cursorVal = String(ExecKit.param('cursor', 'arrow'));
    var zoomVal = Number(ExecKit.param('zoom', 1)) || 1;

    if (stage) {
      stage.setAttribute('data-aspect', isPortrait ? '9:16' : W === H ? '1:1' : '16:9');
      stage.style.padding = Math.round(H * 0.085) + 'px ' + Math.round(W * 0.085) + 'px ' + Math.round(H * (isPortrait ? 0.2 : 0.1)) + 'px';
    }
    if (zoomFrame) {
      zoomFrame.style.transform = 'scale(' + zoomVal.toFixed(3) + ')';
    }

    var hasInjectedMarkup = Boolean(screenMarkup && screenMarkup.children && screenMarkup.children.length > 0);
    if (hasInjectedMarkup && screenMarkup) {
      screenMarkup.style.display = 'block';
      if (screenImg) screenImg.style.display = 'none';
      if (screenFallback) screenFallback.style.display = 'none';
    } else if (frameVal.length > 0 && screenImg) {
      screenImg.setAttribute('src', frameVal);
      screenImg.style.display = 'block';
      if (screenMarkup) screenMarkup.style.display = 'none';
      if (screenFallback) screenFallback.style.display = 'none';
    } else {
      if (screenImg) {
        screenImg.removeAttribute('src');
        screenImg.style.display = 'none';
      }
      if (screenMarkup) screenMarkup.style.display = 'none';
      if (screenFallback) screenFallback.style.display = 'flex';
    }

    var parsedSteps = [];
    try {
      var candidate = JSON.parse(stepsRaw);
      if (Array.isArray(candidate)) parsedSteps = candidate;
    } catch (_err) {
      parsedSteps = [];
    }

    if (screenStage) {
      screenStage.setAttribute('data-steps-hash', String(stepsRaw.length) + ':' + parsedSteps.length);
      screenStage.setAttribute('data-cursor-mode', cursorVal);
    }

    var inDur = Math.min(0.45, clipDur * 0.2);
    if (winEl) {
      gsap.set(winEl, { y: 24, opacity: 0 });
      tl.to(winEl, { y: 0, opacity: 1, duration: inDur, ease: 'power3.out' }, 0.04);
    }
    ExecKit.uiDemo.run(tl, { root: screenStage, steps: parsedSteps, cursor: cursorVal, at: 0.12 });

    window.__timelines = window.__timelines || {};
    window.__timelines["$ID"] = tl;
  </script>
</template>`,
};
