/**
 * Bottom composer — the pill's twin inside the hub (report §5.3).
 * Renders: the live-mic waveform (frozen between sessions) + the typed-turn
 * input row, enabled exactly when the core would accept typed text.
 * Why: expanding to the hub must not change the interaction model; the mic
 * stays live (same waveform seam as the pill) and typing is a second channel
 * into the same brain, so voice and text land in one transcript store.
 * How it fits: audio:level → WaveformView (subscribes itself, bypasses React
 * state — report §10); Enter/➤ → ipc.sendText(sessionId ?? '', text) → core
 * mints/reuses the session and treats it like a spoken turn.
 * Contract (mirrors the core's send_text guard exactly): typed input lands
 * only while the board is idle — between turns and between sessions — so the
 * input is enabled precisely then; during a live voice turn it is disabled
 * with a placeholder saying why. Anything else would race a running turn.
 */
import { useRef, useState } from 'react';
import { sendText } from '../shared/ipc.js';
import type { SessionState } from '../shared/events.js';
import { WaveformView } from '../shared/react/index.js';

/** Who-has-the-floor → waveform color. Same semantics as the pill's glow:
 * ember = you're being heard, periwinkle = agent, amber = tools running. */
const STATE_COLOR: Partial<Record<SessionState, string>> = {
  listening: '--accent-listen',
  ptt_capture: '--accent-listen',
  handsfree_locked: '--accent-listen',
  thinking: '--accent-agent',
  speaking: '--accent-agent',
  acting: '--accent-act',
};

/** Render-only props mirrored from the core by main.tsx. */
export interface ComposerProps {
  /** Latest FSM state — gates typing and colors the waveform. */
  state: SessionState;
  /** Live session typed turns attach to; null = between sessions, where
   * submit sends '' and the core mints a fresh conversation. */
  sessionId: string | null;
}

/** The composer row. Forward-only: no local state transition on submit — the
 * core echoes the text back as transcript events, which is what renders it. */
export function Composer({ state, sessionId }: ComposerProps): React.JSX.Element {
  const [text, setText] = useState('');

  // States without a color entry (idle, error, background) keep the LAST tint
  // rather than hard-cutting — same "never snap the glow" rule as the old
  // composer. A ref remembers it across renders; ember is the boot default
  // (matches waveform.ts's own default). Idempotent, so render-time is safe.
  const lastColor = useRef('--accent-listen');
  const stateColor = STATE_COLOR[state];
  if (stateColor) lastColor.current = stateColor;

  /** Enabled-ness mirrors the core's send_text guard: typing lands at idle
   * only — enabling it mid-turn would just have the core drop the text. */
  const canType = state === 'idle';

  const submit = (): void => {
    const t = text.trim();
    if (!canType || !t) return;
    // '' = "start a fresh conversation": at idle there is no live id, so the
    // core mints the session (send_text's documented empty-id contract).
    void sendText(sessionId ?? '', t);
    setText('');
  };

  return (
    <>
      {/* Frozen bars read as "mic parked"; resuming is what makes the hub feel
          live the instant a session starts. Levels never touch React state.
          Fixed 28px height: bars scaleY inside it — layout never reflows. */}
      <WaveformView
        className="composer-wave mb-2 h-7"
        colorVar={lastColor.current}
        active={sessionId !== null}
      />
      <div className="flex gap-2">
        {/* focus: typing = your turn, so the border warms to ember; the
            transition rides focus too (port of the old :focus-only rule, so
            blur snaps back exactly as before). 9px has no spacing step. */}
        <input
          className={
            'type-caption flex-1 rounded-pill border border-stroke bg-transparent px-3 py-[9px] ' +
            'text-text-primary outline-none placeholder:text-text-dim ' +
            'focus:border-accent-listen focus:transition-[border-color] ' +
            'focus:duration-(--dur-fade) focus:ease-resize ' +
            'disabled:cursor-default disabled:opacity-40'
          }
          type="text"
          value={text}
          disabled={!canType}
          placeholder={
            canType
              ? 'type to start a conversation — or tap ⌥Space to speak'
              : 'voice has the floor — typing lands between turns'
          }
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') submit();
          }}
        />
        <button
          className={
            'type-button cursor-pointer rounded-pill border border-stroke bg-transparent px-4 ' +
            'text-text-primary disabled:cursor-default disabled:opacity-40'
          }
          title="Send"
          disabled={!canType}
          onClick={submit}
        >
          ➤
        </button>
      </div>
    </>
  );
}
