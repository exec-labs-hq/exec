/**
 * Browser dev harness for the HUB (the "admin panel") — populate + drive it
 * with no Tauri, mirroring the overlay's shared/dev-harness.ts.
 * Why: the console renders only what the core broadcasts (sessions, transcript,
 * perms, gates). Under plain `vite` nothing emits, so `/console/` shows its empty
 * resting state — you'd have to boot Rust + the sidecar and physically
 * fn/space-then-lock to ever see a populated console. This seeds a realistic live
 * session and adds a small toolbar so every console surface is reachable instantly.
 * How it fits: console/main.tsx calls installConsoleDevControls() only when
 * `import.meta.env.DEV` and no `__TAURI_INTERNALS__` (i.e. `npm run dev`/`design`,
 * never the real app). Buttons call devEmit() (shared/dev-bus.ts); ipc.ts routes
 * the console's listeners to that same bus, so the console reacts as if the core spoke.
 * Nothing here ships — the call site is dead-eliminated from `vite build`.
 */
import { devEmit } from '../shared/dev-bus.js';
import type { SessionState } from '../shared/events.js';

// One fixed conversation id for the whole dev session, so agent:token / agent:tool
// pass SessionView's session_id filter (it drops events from other conversations).
const SID = 'dev-session';

// The agent reply, streamed one token at a time so the transcript fills like the
// real thing (SessionView appends tokens; it never rewrites).
const REPLY =
  'Done — I moved token expiry into auth/tokens.py, switched the boundary check to <=, and the suite is green now. '
    .split(' ')
    .map((w) => `${w} `);

/** Broadcast a live FSM state for the dev session (session_id set = "a
 * conversation is on foot", which lights the sidebar live card + session pane). */
function setState(state: SessionState): void {
  const mode = state === 'handsfree_locked' ? 'hands_free' : 'push_to_talk';
  const session_id = state === 'idle' || state === 'error' ? null : SID;
  devEmit('state:changed', { state, mode, session_id });
}

/** Stream the user's utterance, then the agent's reply + a tool row — the same
 * event order a real turn produces, so SessionView's reducer builds a real
 * transcript. Staggered with timeouts so each React commit lands first. */
function seedTranscript(): void {
  const utterance = 'fix the failing auth test — the token expiry one';
  devEmit('stt:partial', { text: utterance });
  window.setTimeout(() => devEmit('stt:final', { text: utterance }), 220);
  window.setTimeout(() => {
    setState('acting');
    devEmit('agent:tool', {
      session_id: SID,
      id: 'tool-1',
      name: 'bash',
      summary: 'pytest -k token_expiry',
      status: 'running',
      elapsed_ms: 0,
    });
  }, 350);
  window.setTimeout(() => {
    devEmit('agent:tool', {
      session_id: SID,
      id: 'tool-1',
      name: 'bash',
      summary: '3 failed — token expiry boundary',
      result: 'FAILED tests/test_auth.py::test_token_expiry\nExpected token to be expired at boundary.\n3 failed, 12 passed',
      status: 'ok',
      elapsed_ms: 840,
    });
    setState('speaking');
    REPLY.forEach((text) => devEmit('agent:token', { session_id: SID, text }));
  }, 800);
}

/** Seed a believable populated console: granted perms, a live session, a transcript. */
function seedHub(): void {
  devEmit('perms:changed', { mic: true, accessibility: true, screen: null });
  setState('thinking');
  window.setTimeout(seedTranscript, 250);
}

/** Build one toolbar button in the shared dev-bar style. */
function button(label: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.textContent = label;
  b.onclick = onClick;
  b.style.cssText =
    'font:12px/1 ui-sans-serif,system-ui;padding:6px 10px;border-radius:8px;' +
    'border:1px solid #3a3a44;background:#1c1c22;color:#e7e7ea;cursor:pointer;';
  return b;
}

/**
 * Mount the console dev toolbar (top-right, clear of the left sidebar) and seed a
 * populated session. Idempotent — StrictMode's double-invoke reuses the bar.
 */
export function installConsoleDevControls(): void {
  if (document.getElementById('exec-console-dev-bar')) return;

  const bar = document.createElement('div');
  bar.id = 'exec-console-dev-bar';
  bar.style.cssText =
    'position:fixed;top:10px;right:10px;z-index:99999;display:flex;flex-wrap:wrap;' +
    'gap:6px;align-items:center;max-width:60vw;justify-content:flex-end;padding:8px;' +
    'border-radius:12px;background:rgba(20,21,27,.85);backdrop-filter:blur(8px);' +
    'border:1px solid #2a2a32;box-shadow:0 8px 30px rgba(0,0,0,.4);';

  const tag = document.createElement('span');
  tag.textContent = 'UI-only · drive the console →';
  tag.style.cssText = 'font:600 12px ui-sans-serif;color:#9aa0b0;margin-right:4px;';
  bar.appendChild(tag);

  // Live states — jump the session pane between the phases of a turn.
  bar.appendChild(button('thinking', () => setState('thinking')));
  bar.appendChild(button('acting', () => setState('acting')));
  bar.appendChild(button('speaking', () => setState('speaking')));
  bar.appendChild(button('idle', () => setState('idle')));

  const sep = document.createElement('span');
  sep.style.cssText = 'width:1px;height:20px;background:#3a3a44;margin:0 2px;';
  bar.appendChild(sep);

  // Streamed content + blocking surfaces (gate/error render in #alerts).
  bar.appendChild(button('replay transcript', seedTranscript));
  bar.appendChild(
    button('long speech', () => {
      const text = 'Please refactor the enter submit hook, preserve shift enter for new lines, update every import, add focused tests for composing input and accessibility, then run the complete test suite and explain any failures before changing unrelated code.';
      setState('ptt_capture');
      devEmit('stt:partial', { text });
      window.setTimeout(() => devEmit('stt:final', { text }), 1_200);
    }),
  );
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
    button('+ error', () => {
      setState('error');
      devEmit('error', {
        kind: 'sidecar',
        message: 'Sample error — the core lost the mic device.',
        transient: false,
        fix_deeplink: 'x-apple.systempreferences:',
      });
    }),
  );

  const sep2 = document.createElement('span');
  sep2.style.cssText = 'width:1px;height:20px;background:#3a3a44;margin:0 2px;';
  bar.appendChild(sep2);

  // Docking hand-off: toggle the voice capsule between docked (in the IDE) and
  // undocked (handed back to the floating overlay pill). In the real app the
  // shell emits dock:changed on Exec Console focus/blur.
  let docked = true;
  bar.appendChild(
    button('toggle dock', () => {
      docked = !docked;
      devEmit('dock:changed', { docked });
    }),
  );

  const sepDock = document.createElement('span');
  sepDock.style.cssText = 'width:1px;height:20px;background:#3a3a44;margin:0 2px;';
  bar.appendChild(sepDock);

  // Route the content pane - exercise the static pages (core relays open_exec_console as
  // this event in the real app).
  bar.appendChild(button('page: perms', () => devEmit('console:navigate', { page: 'perms' })));
  bar.appendChild(button('page: settings', () => devEmit('console:navigate', { page: 'settings' })));
  bar.appendChild(button('page: live', () => devEmit('console:navigate', { page: 'live' })));

  const sepHealth = document.createElement('span');
  sepHealth.style.cssText = 'width:1px;height:20px;background:#3a3a44;margin:0 2px;';
  bar.appendChild(sepHealth);
  bar.appendChild(button('service: down', () => devEmit('service:health', {
    service: 'core', state: 'unavailable', message: 'Exec needs to restart.', retryable: true,
  })));
  bar.appendChild(button('service: recovering', () => devEmit('service:health', {
    service: 'core', state: 'recovering', message: 'Exec is recovering.', retryable: false,
  })));
  bar.appendChild(button('service: ready', () => devEmit('service:health', {
    service: 'core', state: 'healthy', message: 'Exec is ready.', retryable: false,
  })));

  document.body.appendChild(bar);

  seedHub();
}
