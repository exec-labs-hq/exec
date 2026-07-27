/**
 * Browser dev toolbar for the overlay — drive every pill face by hand, no Tauri.
 * Why: iterating on the pill normally means booting Rust + the sidecar and
 * physically talking to trigger each state. `npm run ui` skips all that; this
 * harness renders a control strip that fires the same core events the real app
 * would, and pins the pill bottom-centre (where the OS window puts it) on a
 * neutral backdrop so you see it exactly as on screen.
 * How it fits: overlay/main.tsx calls installOverlayDevControls() only when
 * `import.meta.env.DEV` and no `__TAURI_INTERNALS__` (i.e. `npm run ui`). The
 * buttons call devEmit() (dev-bus.ts); ipc.ts routes the overlay's listeners to
 * that same bus, so the Pill reacts as if the core broadcast the event. Nothing
 * here ships — the call site is dead-eliminated from `vite build`.
 */
import { devEmit } from './dev-bus.js';
import type { SessionState } from './events.js';

// One fixed conversation id for the whole session, so caption/tool events pass
// the Pill's session_id filter (it drops events from other conversations).
const SID = 'dev-session';

// The pill's on-screen size per state — mirrors src-tauri/src/overlay/
// positioner.rs `size_for` exactly. In the real app the OS window is this size
// and the CSS fills it; here we size the mount node so the layout matches.
const SIZE: Record<SessionState, [number, number]> = {
  idle: [48, 32],
  background: [48, 32],
  listening: [760, 144],
  ptt_capture: [760, 144],
  thinking: [760, 144],
  handsfree_locked: [760, 144],
  speaking: [760, 144],
  acting: [760, 208],
  error: [760, 184],
};

// The states worth a button, in the order a real session moves through them.
const STATES: SessionState[] = [
  'idle',
  'listening',
  'ptt_capture',
  'thinking',
  'speaking',
  'handsfree_locked',
  'acting',
  'background',
  'error',
];

/** Broadcast a state change and resize the mount node to match the pill. */
function setState(state: SessionState): void {
  const mode = state === 'handsfree_locked' ? 'hands_free' : 'push_to_talk';
  devEmit('state:changed', { state, mode, session_id: SID });
  const root = document.getElementById('root');
  if (root) {
    const [w, h] = SIZE[state];
    root.style.width = `${w}px`;
    root.style.height = `${h}px`;
  }
}

/** Build one toolbar button. */
function button(label: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.textContent = label;
  b.onclick = onClick;
  b.style.cssText =
    'font:12px/1 ui-sans-serif,system-ui;padding:6px 10px;border-radius:8px;' +
    'border:1px solid #3a3a44;background:#1c1c22;color:#e7e7ea;cursor:pointer;';
  return b;
}

// A streaming caption faked one token at a time, so ConversationFace shows text.
const REPLY =
  'Sure — I checked the three files you mentioned and the change looks safe to apply. '
    .split(' ')
    .map((w) => `${w} `);

/** Fire a tool row that starts running then flips to ok after a beat. */
function injectTool(): void {
  const id = `tool-${STATES.length}-${REPLY.length}`; // stable-ish, no Date/random
  devEmit('agent:tool', {
    session_id: SID,
    id,
    name: 'read_file',
    summary: 'Reading ~/notes/todo.md',
    status: 'running',
    elapsed_ms: 0,
  });
  window.setTimeout(
    () =>
      devEmit('agent:tool', {
        session_id: SID,
        id,
        name: 'read_file',
        summary: 'Read ~/notes/todo.md',
        result: '- ship voice cluster\n- verify focus hand-off\n- run desktop build',
        status: 'ok',
        elapsed_ms: 840,
      }),
    900,
  );
}

// Handle for the mic-level animation so the toggle can stop it.
let levelTimer: number | null = null;

/** Toggle a 30 Hz mic-level stream so the waveform bars actually move. */
function toggleLevels(btn: HTMLButtonElement): void {
  if (levelTimer !== null) {
    window.clearInterval(levelTimer);
    levelTimer = null;
    btn.textContent = '~ levels: off';
    return;
  }
  btn.textContent = '~ levels: on';
  // A cheap deterministic wobble (no Math.random — keeps behaviour repeatable);
  // phase walks each tick so the 16 bars ripple.
  let t = 0;
  levelTimer = window.setInterval(() => {
    t += 1;
    const peaks = Array.from({ length: 16 }, (_, i) => {
      const v = 0.5 + 0.45 * Math.sin(t / 3 + i / 2);
      return Math.max(0, Math.min(1, v));
    });
    const rms = peaks.reduce((a, b) => a + b, 0) / peaks.length;
    devEmit('audio:level', { rms, peaks });
  }, 33);
}

/**
 * Mount the toolbar, seed idle, and pin the pill bottom-centre. Idempotent —
 * calling twice (React StrictMode double-invoke) reuses the existing bar.
 */
export function installOverlayDevControls(): void {
  if (document.getElementById('exec-dev-bar')) return;

  // Neutral desktop-ish backdrop so the translucent pill is visible, and a hint
  // line marking the screen bottom the OS window would sit above.
  document.body.style.cssText =
    'margin:0;min-height:100vh;background:' +
    'radial-gradient(120% 120% at 50% 0%,#2a2d3a 0%,#14151b 60%,#0d0e12 100%);';

  // Pin the React mount node bottom-centre, matching the real overlay window.
  const root = document.getElementById('root');
  if (root) {
    root.style.cssText =
      'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);' +
      'width:48px;height:32px;overflow:visible;';
  }

  const bar = document.createElement('div');
  bar.id = 'exec-dev-bar';
  bar.style.cssText =
    'position:fixed;top:12px;left:12px;right:12px;z-index:99999;display:flex;' +
    'flex-wrap:wrap;gap:6px;align-items:center;padding:10px;border-radius:12px;' +
    'background:rgba(20,21,27,.85);backdrop-filter:blur(8px);' +
    'border:1px solid #2a2a32;box-shadow:0 8px 30px rgba(0,0,0,.4);';

  const tag = document.createElement('span');
  tag.textContent = 'UI-only · drive the pill →';
  tag.style.cssText = 'font:600 12px ui-sans-serif;color:#9aa0b0;margin-right:4px;';
  bar.appendChild(tag);

  STATES.forEach((s) => bar.appendChild(button(s, () => setState(s))));

  // Separator, then event injectors that layer on top of the current state.
  const sep = document.createElement('span');
  sep.style.cssText = 'width:1px;height:20px;background:#3a3a44;margin:0 4px;';
  bar.appendChild(sep);

  bar.appendChild(
    button('+ caption', () => REPLY.forEach((text) => devEmit('agent:token', { session_id: SID, text }))),
  );
  bar.appendChild(button('+ tool row', injectTool));
  bar.appendChild(
    button('+ approval', () =>
      devEmit('agent:approval_needed', {
        id: 'gate-1',
        description: 'Run `rm -rf ./build` in ~/repository',
        risk: 'high',
      }),
    ),
  );
  bar.appendChild(
    button('+ error', () =>
      devEmit('error', {
        kind: 'sidecar',
        message: 'Sample error — the core lost the mic device.',
        transient: false,
      }),
    ),
  );
  const lvl = button('~ levels: off', () => toggleLevels(lvl));
  bar.appendChild(lvl);

  document.body.appendChild(bar);

  // Start where the real app rests.
  setState('idle');
}
