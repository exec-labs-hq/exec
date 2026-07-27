/**
 * Browser dev harness for the ONBOARDING wizard — walk the whole flow with no
 * Tauri, mirroring shared/dev-harness.ts (overlay) and console-dev-harness.ts.
 * Why: the permission ladder and the two live gesture steps render only what
 * the core broadcasts (perms:changed, state:changed, audio:level). Under plain
 * `vite` nothing emits, so you can't grant a permission or "perform" a gesture
 * to advance. This toolbar fakes those events so the gated flow is fully
 * walkable — grant perms to unlock step 2's Next, "do" push-to-talk to
 * auto-advance, "lock" hands-free to unlock Finish.
 * How it fits: main.tsx calls installOnboardingDevControls() only when
 * `import.meta.env.DEV` and no `__TAURI_INTERNALS__`. Buttons call devEmit()
 * (shared/dev-bus.ts); ipc.ts routes the wizard's listeners to that same bus,
 * so the wizard reacts as if the core spoke. Nothing here ships — the call site
 * is dead-eliminated from `vite build`.
 */
import { devEmit } from '../shared/dev-bus.js';
import type { SessionState } from '../shared/events.js';

const SID = 'dev-onboarding';

/** Broadcast an FSM state for the dev session (drives the tutorials' keycaps,
 * waveform tint, and completion edges). */
function setState(state: SessionState): void {
  const mode = state === 'handsfree_locked' ? 'hands_free' : 'push_to_talk';
  const session_id = state === 'idle' ? null : SID;
  devEmit('state:changed', { state, mode, session_id });
}

// --- fake mic levels so the tutorial waveform actually moves --------------------

let levelTimer: number | null = null;

/** Run a short 30 Hz level burst so the waveform ripples, then stop. */
function pulseLevels(ms: number): void {
  if (levelTimer !== null) window.clearInterval(levelTimer);
  let t = 0;
  levelTimer = window.setInterval(() => {
    t += 1;
    const peaks = Array.from({ length: 16 }, (_, i) =>
      Math.max(0, Math.min(1, 0.5 + 0.45 * Math.sin(t / 3 + i / 2))),
    );
    const rms = peaks.reduce((a, b) => a + b, 0) / peaks.length;
    devEmit('audio:level', { rms, peaks });
  }, 33);
  window.setTimeout(() => {
    if (levelTimer !== null) window.clearInterval(levelTimer);
    levelTimer = null;
  }, ms);
}

// --- scripted gestures ----------------------------------------------------------

/** Mirror the physical voice keys' held-state (drives the onboarding keycaps). */
function setKeys(right_option: boolean, right_command: boolean): void {
  devEmit('voicekeys:changed', { right_option, right_command });
}

/** Emit a user utterance as growing stt:partial hypotheses, then commit it with
 * stt:final (mirrors the bridge, which now emits the finalized utterance). */
function fakeUserSpeech(text: string, startMs: number): void {
  const words = text.split(' ');
  words.forEach((_, i) =>
    window.setTimeout(
      () => devEmit('stt:partial', { text: words.slice(0, i + 1).join(' ') }),
      startMs + i * 170,
    ),
  );
  window.setTimeout(() => devEmit('stt:final', { text }), startMs + words.length * 170);
}

/** Stream an Exec reply as agent:token deltas, session-tagged like the real core. */
function fakeReply(text: string, startMs: number): void {
  const chunks = text.match(/\S+\s*/g) ?? [text];
  chunks.forEach((c, i) =>
    window.setTimeout(() => devEmit('agent:token', { session_id: SID, text: c }), startMs + i * 80),
  );
}

/** Simulate a full push-to-talk: key down, live capture, release into thinking
 * (the ptt_capture → thinking edge TutorialTap waits for), then a text reply. */
function doPushToTalk(): void {
  setKeys(true, false);
  setState('ptt_capture');
  pulseLevels(1400);
  fakeUserSpeech('what can you do', 200);
  window.setTimeout(() => {
    setKeys(false, false);
    setState('thinking');
  }, 1400);
  fakeReply('I can hear you and act on your screen — try asking me to summarize what you see.', 1600);
  window.setTimeout(() => setState('idle'), 3800);
}

/** Simulate hands-free: keys light one-by-one, lock engages, then a bidirectional
 * text exchange; leave it locked so the ring stays lit, then settle back. */
function doHandsfree(): void {
  setKeys(true, false); // right Option first
  window.setTimeout(() => setKeys(true, true), 260); // then right Command → chord
  window.setTimeout(() => setState('handsfree_locked'), 320);
  pulseLevels(2000);
  window.setTimeout(() => setState('listening'), 600); // voice-activity opens a turn
  fakeUserSpeech('what is on my screen', 800);
  window.setTimeout(() => setState('thinking'), 2000);
  fakeReply('Looks like your editor — want me to summarize the open file?', 2200);
  window.setTimeout(() => setState('handsfree_locked'), 4000);
  window.setTimeout(() => {
    setKeys(false, false);
    setState('idle');
  }, 5400);
}

/** Fire a perms snapshot. */
function setPerms(mic: boolean | null, accessibility: boolean, screen: boolean | null): void {
  devEmit('perms:changed', { mic, accessibility, screen });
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
 * Mount the onboarding dev toolbar (top strip) and seed a resting perms/idle
 * snapshot. Idempotent — StrictMode's double-invoke reuses the bar.
 */
export function installOnboardingDevControls(): void {
  if (document.getElementById('exec-onb-dev-bar')) return;

  const bar = document.createElement('div');
  bar.id = 'exec-onb-dev-bar';
  bar.style.cssText =
    'position:fixed;top:10px;left:50%;transform:translateX(-50%);z-index:99999;display:flex;' +
    'flex-wrap:wrap;gap:6px;align-items:center;max-width:92vw;justify-content:center;padding:8px;' +
    'border-radius:12px;background:rgba(20,21,27,.85);backdrop-filter:blur(8px);' +
    'border:1px solid #2a2a32;box-shadow:0 8px 30px rgba(0,0,0,.4);';

  const tag = document.createElement('span');
  tag.textContent = 'UI-only · drive onboarding →';
  tag.style.cssText = 'font:600 12px ui-sans-serif;color:#9aa0b0;margin-right:4px;';
  bar.appendChild(tag);

  bar.appendChild(button('deny perms', () => setPerms(false, false, false)));
  bar.appendChild(button('grant mic+acc', () => setPerms(true, true, null)));
  bar.appendChild(button('grant all', () => setPerms(true, true, true)));

  const sep = document.createElement('span');
  sep.style.cssText = 'width:1px;height:20px;background:#3a3a44;margin:0 2px;';
  bar.appendChild(sep);

  bar.appendChild(button('▶ do push-to-talk', doPushToTalk));
  bar.appendChild(button('▶ lock hands-free', doHandsfree));

  document.body.appendChild(bar);

  // Rest where a fresh install sits: nothing granted, board idle, keys released.
  setPerms(false, false, false);
  setKeys(false, false);
  setState('idle');
}
