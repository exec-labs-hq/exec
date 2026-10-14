/**
 * VoiceCluster - compact realtime voice capsule shared by the console and overlay.
 *
 * The realtime surface has three persistent controls: mic privacy, voice
 * presence, and a shortcut back to the workspace. Harness activity belongs in
 * the selected conversation, not in this voice-only control.
 */
import { useEffect } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { useReducedMotion } from 'framer-motion';
import { ThinkingOrb, type OrbState } from 'thinking-orbs';
import type { SessionState } from '../../../platform/tauri/event-contract.js';
import { MicGlyph, MuteGlyph, WorkGlyph } from '../../../components/icons/index.js';

export interface VoiceClusterProps {
  state: SessionState;
  sessionId?: string | null;
  muted?: boolean;
  ambient?: boolean;
  surface?: 'console' | 'overlay';
  onActivate?: () => void;
  onMuteChange?: (muted: boolean) => void;
  onOpenWork?: () => void;
  onEscape?: () => void;
}

const STATE_LABEL: Record<SessionState, string> = {
  idle: 'Voice is off',
  listening: 'Listening',
  ptt_capture: 'Listening',
  handsfree_locked: 'Listening',
  thinking: 'Listening',
  speaking: 'Speaking',
  acting: 'Listening while work runs',
  background: 'Work continues',
  error: 'Voice is off. Check your microphone.',
};

function orbStateFor(state: SessionState, muted: boolean): OrbState {
  if (muted || state === 'idle' || state === 'background' || state === 'error') return 'working';
  if (state === 'listening' || state === 'ptt_capture' || state === 'handsfree_locked') return 'listening';
  if (state === 'speaking') return 'composing';
  if (state === 'acting') return 'working';
  return 'solving';
}

const shellBase =
  'relative grid h-[78px] w-[min(318px,calc(100vw-32px))] grid-cols-[1fr_80px_1fr] items-center rounded-full ' +
  'border bg-card/95 px-5 shadow-floating backdrop-blur-xl transition-[border-color,box-shadow,opacity] duration-(--duration-medium)';

const controlBase =
  'relative flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-border bg-control text-control-foreground ' +
  'shadow-control outline-none transition-[background,color,border-color,transform,opacity] duration-(--duration-fast) ' +
  'interactive-surface hover:text-foreground active:scale-95 focus-visible:outline focus-visible:outline-2 ' +
  'focus-visible:outline-offset-2 focus-visible:outline-agent';

export function VoiceCluster({
  state,
  muted = false,
  ambient = false,
  surface = 'console',
  onActivate,
  onMuteChange,
  onOpenWork,
  onEscape,
}: VoiceClusterProps): React.JSX.Element {
  const reducedMotion = useReducedMotion();
  const orbState = orbStateFor(state, muted);
  const needsAttention = state === 'error';
  const statusLabel = muted ? 'Muted' : STATE_LABEL[state];
  const workspaceLabel = 'Open workspace';

  useEffect(() => {
    const handleEscape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      onEscape?.();
    };
    document.addEventListener('keydown', handleEscape, true);
    return () => document.removeEventListener('keydown', handleEscape, true);
  }, [onEscape]);

  return (
    <div
      className={`relative flex w-full min-w-0 justify-center ${ambient ? 'opacity-95' : 'opacity-100'}`}
      aria-label={`${statusLabel}. ${workspaceLabel}.`}
      aria-live="polite"
      data-surface={surface}
    >
      <div className={`${shellBase} ${needsAttention ? 'border-border-strong ring-1 ring-inset ring-agent/30' : 'border-border'}`}>
        <div className="flex justify-start">
          <Tooltip content={muted ? 'Unmute microphone' : 'Mute microphone'} hasHoverIndication={false}>
            <button
              type="button"
              className={`${controlBase} ${muted ? 'border-danger/45 bg-danger/15 text-danger' : ''}`}
              aria-label={muted ? 'Unmute microphone' : 'Mute microphone'}
              aria-pressed={muted}
              onClick={() => onMuteChange?.(!muted)}
            >
              <Icon icon={muted ? MuteGlyph : MicGlyph} size="sm" color="inherit" />
            </button>
          </Tooltip>
        </div>

        <Tooltip content={state === 'idle' || state === 'background' ? 'Start voice' : 'Stop voice'} hasHoverIndication={false}>
          <button
            type="button"
            className="mx-auto flex h-16 w-16 items-center justify-center rounded-full outline-none transition-[opacity,transform] duration-(--duration-fast) hover:opacity-90 active:scale-95 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-agent"
            aria-label={statusLabel}
            onClick={onActivate}
          >
          {orbState === 'listening' ? (
            <ThinkingOrb
              state="listening"
              size={64}
              paused={reducedMotion === true}
              aria-label={statusLabel}
            />
          ) : (
            <ThinkingOrb
              state={orbState}
              size={64}
              paused={reducedMotion === true || muted || state === 'idle' || state === 'background' || state === 'error'}
              aria-label={statusLabel}
            />
          )}
          </button>
        </Tooltip>

        <div className="flex justify-end">
          <Tooltip content={workspaceLabel} hasHoverIndication={false}>
            <button
              type="button"
              className={controlBase}
              aria-label={workspaceLabel}
              onClick={onOpenWork}
            >
              <Icon icon={WorkGlyph} size="sm" color="inherit" />
            </button>
          </Tooltip>
        </div>

        <span className="sr-only" aria-live={needsAttention ? 'assertive' : 'polite'}>
          {needsAttention ? 'Needs you' : workspaceLabel}
        </span>
      </div>
    </div>
  );
}
