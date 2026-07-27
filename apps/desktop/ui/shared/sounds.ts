/**
 * sounds.ts — WebAudio-synthesized UI cues; no asset files (report §10).
 * Why: four tiny earcons confirm mode changes when the user is NOT looking at
 * the pill (eyes on their editor); synthesizing keeps the bundle asset-free
 * and playback latency near zero.
 * How it fits: Pill.tsx state transitions → playCue('wake'|'lock'|'send'|'error')
 * → one-shot oscillator+gain envelope on a lazily created shared AudioContext.
 */

/** The four earcons: wake chirp, lock thunk, send tick, error thud (~80–180ms). */
export type Cue = 'wake' | 'lock' | 'send' | 'error';

// --- module state ---------------------------------------------------------------

let enabled = true;
let ctx: AudioContext | null = null; // lazy: don't spin up audio before the first cue

/** Exec Console "sounds" setting lands here; when off, playCue() is a silent no-op. */
export function setSoundsEnabled(on: boolean): void {
  enabled = on;
}

// --- synthesis --------------------------------------------------------------------

/** One enveloped oscillator sweep: freq `from`→`to` over `ms`, peak volume `gain`. */
function tone(
  ac: AudioContext,
  type: OscillatorType,
  from: number,
  to: number,
  ms: number,
  gain: number,
): void {
  const osc = ac.createOscillator();
  const g = ac.createGain();
  const t0 = ac.currentTime;
  const t1 = t0 + ms / 1000;
  osc.type = type;
  osc.frequency.setValueAtTime(from, t0);
  osc.frequency.exponentialRampToValueAtTime(Math.max(1, to), t1);
  // 8ms attack so the onset never clicks; exponential release to silence.
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(gain, t0 + 0.008);
  g.gain.exponentialRampToValueAtTime(0.0001, t1);
  osc.connect(g).connect(ac.destination);
  osc.start(t0);
  osc.stop(t1 + 0.01);
}

/**
 * Play one cue now. Fire-and-forget: if audio is unavailable (no output
 * device, context refused) the pill's visual state still tells the story, so
 * every failure path is a silent no-op — a cue must never throw into a render.
 */
export function playCue(cue: Cue): void {
  if (!enabled) return;
  try {
    ctx = ctx ?? new AudioContext();
    if (ctx.state === 'suspended') void ctx.resume();
    switch (cue) {
      case 'wake': // rising chirp: "I'm listening"
        tone(ctx, 'sine', 520, 880, 80, 0.1);
        break;
      case 'lock': // low thunk: the hands-free mode change must be FELT
        tone(ctx, 'sine', 200, 80, 140, 0.16);
        break;
      case 'send': // short tick: utterance committed
        tone(ctx, 'triangle', 1300, 1300, 35, 0.08);
        break;
      case 'error': // descending thud: something broke
        tone(ctx, 'sine', 240, 110, 180, 0.14);
        break;
    }
  } catch {
    // No audio? The glow/state visuals carry the meaning; stay silent.
  }
}
