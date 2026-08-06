/**
 * Design-studio controller — wires the /dev/ launcher's three controls.
 * Why: one page that shows every window (pill + console) populated, with a shared
 * theme + wallpaper switch, so design iteration needs no Rust, Voice Input Host, and
 * no fn/space/lock ceremony — just `make design` and edit components live.
 * How it fits: dev/index.html hosts same-origin <iframe>s onto /overlay/ and
 * /console/ (each self-seeds via its own dev-harness). Because the frames are
 * same-origin, this script reaches into each frame's document to set the theme,
 * so one toggle themes both real windows at once.
 *
 * Plain terms: the iframes ARE the real pill and console pages. We just sit them on
 * a fake desktop and flip theme/wallpaper from the bar on top.
 */

// `export {}` makes this file a module (it has no imports). Without it TS treats
// it as a global script, where a top-level `const frames` would clash with the
// ambient `window.frames` global — hence the pane list is named `panes`.
export {};

type Theme = 'auto' | 'light' | 'dark';

const THEMES: Theme[] = ['auto', 'light', 'dark'];
const BACKDROPS = ['1', '2', '3']; // dark · light · vivid (see dev.css [data-bg])

const panes = Array.from(document.querySelectorAll<HTMLIFrameElement>('iframe[data-frame]'));
const stage = document.getElementById('stage');
const themeBtn = document.getElementById('theme-btn');
const bgBtn = document.getElementById('bg-btn');
const reloadBtn = document.getElementById('reload-btn');

let themeIdx = 0;
let bgIdx = 0;

/** Current theme, guarded against the empty-index case (noUncheckedIndexedAccess). */
function theme(): Theme {
  return THEMES[themeIdx] ?? 'auto';
}

/**
 * Push the current theme into one frame's <html data-theme>. Same-origin, so we
 * can touch the frame's document directly; 'auto' removes the attribute so the
 * app falls back to the canonical index.css theme contract.
 */
function applyThemeToFrame(frame: HTMLIFrameElement): void {
  const doc = frame.contentDocument;
  if (!doc) return; // not loaded yet — the frame's `load` handler re-applies
  const t = theme();
  if (t === 'auto') delete doc.documentElement.dataset.theme;
  else doc.documentElement.dataset.theme = t;
}

/** Apply the theme to every frame (called on toggle and on each frame load). */
function applyTheme(): void {
  const t = theme();
  // charAt (not t[0]) returns string, never undefined under noUncheckedIndexedAccess.
  if (themeBtn) themeBtn.textContent = t.charAt(0).toUpperCase() + t.slice(1);
  panes.forEach(applyThemeToFrame);
}

/** Cycle the studio wallpaper — eyeball the translucent UI over light/dark/busy. */
function applyBackdrop(): void {
  const bg = BACKDROPS[bgIdx] ?? '1';
  if (stage) stage.dataset.bg = bg;
  if (bgBtn) bgBtn.textContent = bg;
}

// Re-assert the theme whenever a frame (re)loads — HMR and the reload button
// both remount the frame's document, which would otherwise revert to OS theme.
panes.forEach((frame) => frame.addEventListener('load', () => applyThemeToFrame(frame)));

themeBtn?.addEventListener('click', () => {
  themeIdx = (themeIdx + 1) % THEMES.length;
  applyTheme();
});

bgBtn?.addEventListener('click', () => {
  bgIdx = (bgIdx + 1) % BACKDROPS.length;
  applyBackdrop();
});

// Reload both frames — a hard reset of their mock session (re-seeds the harnesses).
reloadBtn?.addEventListener('click', () => {
  panes.forEach((frame) => {
    // eslint-disable-next-line no-self-assign -- reassigning src forces a reload
    frame.src = frame.src;
  });
});

applyTheme();
applyBackdrop();
