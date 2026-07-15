/**
 * Capsule — the signature voice composer (2026-07-15 redesign, modeled on the
 * reference IDE composer). A spacious rounded-rect, near-black surface with:
 * a top row (repo/workspace selectors + voice status), a live-transcription
 * input line, and a bottom control bar (model · reasoning · context · attach on
 * the left; a light Run/Create button on the right).
 * Why: this is the product's defining interaction; it must read like the
 * reference composer, not a cramped pill. Shared between the docked IDE region
 * and the floating overlay so the two never drift.
 * How it fits: mounted with a mapped voice state + live transcript; state comes
 * in as props, intents go out as callbacks. Voice visuals map onto the FSM
 * (idle/listening/thinking/executing/completed) — the capsule never decides
 * transitions.
 */
import type { JSX } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import type { IconName, IconType } from '@astryxdesign/core/Icon';
import type { SessionState } from '../shared/events.js';
import { WaveformView } from '../shared/react/waveform.js';
import {
  AttachGlyph,
  CapsuleRepoGlyph,
  ContextGlyph,
  FastGlyph,
  ModelGlyph,
  ReasoningGlyph,
  RunGlyph,
  WorkspaceGlyph,
} from '../shared/icons.js';

// --- voice-state vocabulary -----------------------------------------------------

export type VoiceUiState = 'idle' | 'listening' | 'thinking' | 'executing' | 'completed';

/** Map a core SessionState onto the capsule's five visual states. */
export function voiceStateOf(state: SessionState): VoiceUiState {
  switch (state) {
    case 'listening':
    case 'ptt_capture':
    case 'handsfree_locked':
      return 'listening';
    case 'thinking':
    case 'speaking':
      return 'thinking';
    case 'acting':
      return 'executing';
    default:
      return 'idle';
  }
}

const VOICE: Record<VoiceUiState, { accent: string; label: string; dot: string }> = {
  idle: { accent: 'var(--color-text-dim)', label: 'Ready', dot: 'bg-text-dim' },
  listening: { accent: 'var(--color-accent-listen)', label: 'Listening', dot: 'bg-accent-listen' },
  thinking: { accent: 'var(--color-accent-agent)', label: 'Thinking', dot: 'bg-accent-agent' },
  executing: { accent: 'var(--color-accent-act)', label: 'Working', dot: 'bg-accent-act' },
  completed: { accent: 'var(--color-success)', label: 'Done', dot: 'bg-success' },
};

// --- borderless text control (repo/workspace/model/reasoning) -------------------

function Control({
  icon,
  label,
  chevron,
  onClick,
}: {
  icon: IconName | IconType;
  label: string;
  chevron?: boolean;
  onClick?: () => void;
}): JSX.Element {
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      className={
        'flex items-center gap-1.5 rounded-md px-1.5 py-1 text-[12.5px] text-neutral-400 ' +
        'transition-colors duration-(--dur-fade) hover:bg-white/[0.06] hover:text-neutral-100 ' +
        'outline-none focus-visible:outline focus-visible:outline-1 focus-visible:outline-white/40'
      }
    >
      <Icon icon={icon} size="xsm" color="secondary" />
      <span className="max-w-[120px] truncate">{label}</span>
      {chevron && <span className="text-[10px] text-neutral-500">⌄</span>}
    </button>
  );
}

function IconOnly({
  icon,
  label,
  onClick,
}: {
  icon: IconName | IconType;
  label: string;
  onClick?: () => void;
}): JSX.Element {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className="flex h-7 w-7 items-center justify-center rounded-md text-neutral-400 transition-colors duration-(--dur-fade) hover:bg-white/[0.06] hover:text-neutral-100"
    >
      <Icon icon={icon} size="sm" color="secondary" />
    </button>
  );
}

// --- capsule --------------------------------------------------------------------

export interface CapsuleProps {
  voice: VoiceUiState;
  transcript?: string;
  repo?: string;
  workspace?: string;
  model?: string;
  reasoning?: string;
  statusActions?: JSX.Element;
  footer?: JSX.Element | null;
  onActivate?: () => void;
  onRun?: () => void;
  onPickRepo?: () => void;
  onPickWorkspace?: () => void;
  onPickModel?: () => void;
  onPickReasoning?: () => void;
  onPickContext?: () => void;
  onAttach?: () => void;
}

export function Capsule({
  voice,
  transcript = '',
  repo,
  workspace = 'Personal',
  model = 'GPT-5.5',
  reasoning = 'High',
  statusActions,
  footer,
  onActivate,
  onRun,
  onPickRepo,
  onPickWorkspace,
  onPickModel,
  onPickReasoning,
  onPickContext,
  onAttach,
}: CapsuleProps): JSX.Element {
  const v = VOICE[voice];
  const listening = voice === 'listening';
  const active = voice !== 'idle' && voice !== 'completed';
  const hasText = transcript.trim().length > 0;
  const prompt = hasText ? transcript : 'Ask anything, or speak to build';

  return (
    <div
      data-voice={voice}
      className="flex w-full flex-col gap-3 rounded-[16px] border border-stroke-strong bg-surface-elevated px-4 pb-3 pt-3.5 shadow-panel"
    >
      {/* Top row: repo + workspace selectors (left) · voice status (right). */}
      <div className="flex items-center gap-1">
        <Control icon={CapsuleRepoGlyph} label={repo ?? 'Select repo'} chevron onClick={onPickRepo} />
        <span className="text-neutral-700">/</span>
        <Control icon={WorkspaceGlyph} label={workspace} chevron onClick={onPickWorkspace} />
        <div className="ml-auto flex items-center gap-2 pr-1">
          {listening && <WaveformView colorVar="--accent-listen" className="h-4 w-14" />}
          <span
            className={
              `h-1.5 w-1.5 rounded-full ${v.dot} ` +
              (active ? 'animate-[live-breathe_1200ms_ease-in-out_infinite]' : '')
            }
          />
          <span className="text-[11.5px] text-neutral-400">{v.label}</span>
          {statusActions}
        </div>
      </div>

      {/* Transcription / prompt line — the "input". */}
      <button
        type="button"
        onClick={onActivate}
        className="flex min-h-[26px] w-full items-center gap-2.5 text-left"
      >
        <span
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border transition-colors"
          style={{
            borderColor: active ? v.accent : 'var(--color-stroke-strong)',
            background: active ? `color-mix(in srgb, ${v.accent} 18%, transparent)` : 'transparent',
          }}
        >
          <span className="h-1.5 w-1.5 rounded-full" style={{ background: v.accent }} />
        </span>
        <span className={'truncate text-[14px] ' + (hasText ? 'text-neutral-100' : 'text-neutral-500')}>
          {prompt}
        </span>
      </button>

      {/* Control bar: model · reasoning · context · attach (left) · Run (right). */}
      <div className="flex items-center gap-0.5">
        <Control icon={ModelGlyph} label={model} chevron onClick={onPickModel} />
        <IconOnly icon={FastGlyph} label="Fast" />
        <Control icon={ReasoningGlyph} label={reasoning} onClick={onPickReasoning} />
        <IconOnly icon={ContextGlyph} label="Context" onClick={onPickContext} />
        <div className="ml-auto flex items-center gap-1">
          <IconOnly icon={AttachGlyph} label="Attach" onClick={onAttach} />
          <button
            type="button"
            onClick={onRun}
            aria-label="Run"
            className={
              'flex h-8 items-center gap-1.5 rounded-lg bg-[#ededed] px-3 text-[13px] font-medium text-black ' +
              'transition-transform duration-(--dur-fade) hover:bg-white active:scale-95 ' +
              'outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/70'
            }
          >
            <Icon icon={RunGlyph} size="xsm" color="primary" />
          </button>
        </div>
      </div>

      {footer && <div className="min-w-0 border-t border-white/10 pt-2">{footer}</div>}
    </div>
  );
}
