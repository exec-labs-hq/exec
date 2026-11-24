import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';

import { ChevronDownGlyph, MicGlyph, MuteGlyph, StopGlyph, XGlyph } from '../../../components/icons/index.js';
import type { SessionState } from '../../../platform/tauri/event-contract.js';
import { VOICE_LABELS } from '../model/voice-labels.js';
import type { CompanionDestination } from '../../../platform/tauri/companion.js';
import { destinationKind } from './VoiceDestinationIcon.js';
import { talkKeysLabel } from '../runtime/useTalkKeyCues.js';
import { callStateText } from '../model/call-state.js';
import { talkKeyLines, type TalkKeyCues } from '../model/talk-key-lines.js';
import { splitDestinationLabel } from '../model/destination.js';
import type { PillAgent } from '../model/agent-identity.js';
import { VoiceAgentIcons, type VoiceAgentIconsProps } from './VoiceAgentIcons.js';
import { VoiceModelLabel, VoiceModelTrigger, type VoiceModelTriggerProps } from './VoiceModelTrigger.js';
import { barsStateFor, type BarsState } from './VoiceBars.js';
import { VoicePillOpenButton } from './VoicePillOpenButton.js';
import { VoiceStatusLine, VoiceStatusMark } from './VoiceStatusMark.js';
import { VoiceWaveform } from './VoiceWaveform.js';

export interface VoiceCallPillProps {
  state: SessionState;
  muted: boolean;
  /** `Tasks`, or `project - agent`. */
  destinationLabel: string;
  destinationChoice?: CompanionDestination | null;
  /** The pill sits in its own window, which the person moves by dragging the pill's body. */
  movesWindow?: boolean;
  dragging?: boolean;
  /** One coding-agent icon; model details are available on hover. Absent when no agent is known. */
  agent?: PillAgent | null;
  /** The lesson being taught: which step, out of how many are known so far. */
  lesson?: { step: number; total: number } | null;
  /** Ending the call failed. The call is still live, so say so and make End a retry. */
  endFailed?: boolean;
  configurationPending?: boolean;
  configurationError?: string;
  /** Hands-free is locked, or what was just said was not heard. */
  talk?: TalkKeyCues;
  /** Where work goes can be changed: the destination becomes a button that opens the list. */
  picker?: { open: boolean; onToggle: () => void } | null;
  /** The agent can be changed: the agent mark becomes a button that opens the list of agents. */
  agentPicker?: VoiceAgentIconsProps['picker'];
  /** The model and effort can be changed: a button beside the agent opens the effort popover. */
  modelPicker?: VoiceModelTriggerProps | null;
  onStopLesson?: () => void;
  /** Available in the floating window, where the Console is one click away. */
  onOpenConsole?: () => void;
  onWindowDrag?: () => Promise<void>;
  onMuteChange: (muted: boolean) => void;
  onEnd: () => void;
}

const NO_CUES: TalkKeyCues = { handsFree: false, unheard: false };
const focusRing =
  'outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-agent';
const base =
  `flex shrink-0 items-center justify-center rounded-pill ${focusRing} `
  + 'transition-colors duration-(--duration-fast) motion-reduce:transition-none';
const circle = `${base} size-8`;
const neutral = `${circle} bg-muted text-foreground hover:bg-border-strong`;
const quiet = (movesWindow: boolean): string => (movesWindow ? 'pointer-events-none' : '');
/** Text that explains itself on hover: it is its own drag region and its children stay passive. */
const hoverable = (movesWindow: boolean): string => (movesWindow ? 'pointer-events-auto [&_*]:pointer-events-none' : '');
const dragRegion = (movesWindow: boolean): Record<string, true> => (movesWindow ? { 'data-tauri-drag-region': true } : {});

/**
 * The status and destination sit above the agent, model and call controls.
 * The floating body opens Exec, with each control a separate pointer target. Dragging the body
 * moves its window. End is the solid button so it stays distinct from Mute. A destination picker
 * is always shown when offered; a passive destination is shown only when it differs from Tasks.
 */
export function VoiceCallPill({
  state, muted, destinationLabel, destinationChoice, movesWindow = false, dragging = false, agent = null, lesson = null, endFailed = false, configurationPending = false, configurationError, talk = NO_CUES, picker = null, agentPicker = null, modelPicker = null, onStopLesson, onOpenConsole, onWindowDrag, onMuteChange, onEnd,
}: VoiceCallPillProps): React.JSX.Element {
  const teaching = lesson !== null && !muted;
  const lines = talkKeyLines(state, muted, talk, talkKeysLabel());
  const feedback = configurationPending ? 'Changing agent...' : configurationError ? `Couldn't change agent. ${configurationError}` : '';
  const text = endFailed ? 'End failed' : configurationPending ? 'Changing agent...' : configurationError ? "Couldn't change agent" : teaching ? `Teaching ${lesson.step} of ${lesson.total}` : lines.status ?? callStateText(state, muted);
  const endLabel = endFailed ? "Retry ending call. Couldn't end the call." : 'End call';
  const { place, agent: agentLabel } = destinationChoice && destinationKind(destinationChoice) !== 'project'
    ? { place: destinationLabel, agent: null } : splitDestinationLabel(destinationLabel);
  const bars: BarsState = teaching ? 'speaking' : barsStateFor(state, muted);
  const showDestination = picker !== null || !(place === 'Tasks' && agentLabel === null);
  const showWaveform = !teaching && !endFailed && !feedback && !lines.arming && !lines.unheard;
  const canStopLesson = lesson !== null && onStopLesson !== undefined;
  const opensConsole = movesWindow && onOpenConsole !== undefined;
  const nativeDrag = movesWindow && !opensConsole;
  const controls = opensConsole ? 'relative pointer-events-none [&_button]:pointer-events-auto' : '';
  return (
    <div
      role="group"
      aria-label={`${VOICE_LABELS.call} Work goes to ${destinationLabel}.${endFailed ? " Couldn't end the call. Try ending it again." : ''}${feedback ? ` ${feedback}` : ''}`}
      aria-busy={configurationPending || undefined}
      title={configurationError}
      {...dragRegion(nativeDrag)}
      data-dragging={dragging}
      className={`voice-call-pill relative flex h-26 max-w-full select-none flex-col gap-2.5 rounded-sm border border-border bg-floating-panel p-2 shadow-floating ${movesWindow ? 'w-full' : 'shrink-0'}`}
    >
      {opensConsole ? <VoicePillOpenButton onOpen={onOpenConsole} onDrag={onWindowDrag} dragging={dragging} radiusClassName="rounded-sm" /> : null}
      <div className={`flex min-h-0 flex-1 items-center gap-2 rounded-sm bg-muted px-2 ${quiet(movesWindow)}`}>
        <VoiceStatusMark bars={bars} size="sm" arming={lines.arming} locked={lines.locked} unheard={lines.unheard}
          botPreset={destinationKind(destinationChoice) === 'bot' ? destinationChoice?.appearance ?? 'slate' : undefined} />
        <div className={`relative flex min-w-0 flex-1 flex-col justify-center overflow-hidden ${picker !== null ? '-ml-1.5 pl-1.5' : ''} ${quiet(movesWindow)}`}>
          <div className="flex min-w-0 items-baseline gap-2 whitespace-nowrap">
            <VoiceStatusLine text={text} arming={lines.arming && !endFailed && !feedback} className={endFailed || (configurationError && !configurationPending) ? 'text-danger' : 'text-foreground'} />
          </div>
          <div className="flex min-w-0 items-center whitespace-nowrap type-micro text-muted-foreground">
            {lines.detail !== null && <span className={picker !== null ? 'sr-only' : 'truncate'} data-testid="talk-key-hint">{lines.detail}</span>}
            {showDestination && picker !== null ? (
              <button
                type="button"
                aria-haspopup="listbox"
                aria-expanded={picker.open}
                aria-label={`Change where work goes. Now ${destinationLabel}.`}
                title={`${destinationLabel}. Change where work goes.${lines.detail ? ` ${lines.detail}` : ''}`}
                data-testid="destination-picker"
                onClick={picker.onToggle}
                className={`-ml-1.5 flex h-5 min-w-0 items-center gap-1 overflow-hidden rounded-pill px-1.5 text-left transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground motion-reduce:transition-none ${picker.open ? 'bg-muted text-foreground' : ''} ${focusRing} ${movesWindow ? 'pointer-events-auto' : ''}`}
              >
                <span className="truncate">{place}</span>
                <Icon icon={ChevronDownGlyph} size="xsm" color="inherit" className={picker.open ? 'rotate-180' : ''} />
              </button>
            ) : showDestination && lines.detail === null ? (
              <span
                className={`min-w-0 flex-1 truncate ${hoverable(nativeDrag)}`}
                title={destinationLabel}
                data-testid="destination"
                {...dragRegion(nativeDrag)}
              >
                <span className="truncate">{place}</span>
              </span>
            ) : null}
          </div>
        </div>
        {showWaveform && <VoiceWaveform listening={bars === 'listening'} />}
      </div>
      {/* Only buttons intercept the body's click target; passive icons and gaps open Exec too. */}
      <div className="flex h-8 min-w-0 shrink-0 items-center">
        <div className={`flex min-w-0 flex-2 items-center ${controls}`} data-testid="pill-tools">
          <div className="flex min-w-0 flex-1 items-center justify-around empty:hidden" data-testid="pill-config">
            <VoiceAgentIcons agent={agent} movesWindow={movesWindow} picker={agentPicker} />
            {modelPicker !== null ? <VoiceModelTrigger {...modelPicker} movesWindow={movesWindow} />
              : agent?.modelName ? <VoiceModelLabel modelName={agent.modelName} movesWindow={movesWindow} /> : null}
          </div>
        </div>
        <div className={`flex min-w-max items-center justify-around ${canStopLesson ? 'flex-3' : 'flex-2'} ${controls}`}>
          {canStopLesson ? (
            <Tooltip content="Stop the lesson" hasHoverIndication={false} isEnabled={!movesWindow}>
              <button type="button" className={neutral} aria-label="Stop the lesson" onClick={onStopLesson}>
                <Icon icon={StopGlyph} size="sm" color="inherit" />
              </button>
            </Tooltip>
          ) : null}
          <Tooltip content={muted ? 'Unmute microphone' : 'Mute microphone'} hasHoverIndication={false} isEnabled={!movesWindow}>
            <button
              type="button"
              className={muted ? `${circle} bg-danger/15 text-danger hover:bg-danger/25` : neutral}
              aria-label={muted ? 'Unmute microphone' : 'Mute microphone'}
              aria-pressed={muted}
              onClick={() => onMuteChange(!muted)}
            >
              <Icon icon={muted ? MuteGlyph : MicGlyph} size="sm" color="inherit" />
            </button>
          </Tooltip>
          <Tooltip content={endLabel} hasHoverIndication={false} isEnabled={!movesWindow}>
            <button type="button" className={`${circle} bg-danger text-destructive-foreground hover:bg-danger/85`} aria-label={endLabel} onClick={onEnd}>
              <Icon icon={XGlyph} size="sm" color="inherit" />
            </button>
          </Tooltip>
        </div>
      </div>
      {dragging ? <span className="sr-only" role="status">Dragging voice controls. Release to place them in a screen corner.</span> : null}
    </div>
  );
}
