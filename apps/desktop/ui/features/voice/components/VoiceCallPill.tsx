import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';

import { ChevronDownGlyph, MicGlyph, MuteGlyph, StopGlyph, XGlyph } from '../../../components/icons/index.js';
import type { SessionState } from '../../../platform/tauri/event-contract.js';
import { useVoiceName } from '../runtime/useVoiceName.js';
import { talkKeysLabel } from '../runtime/useTalkKeyCues.js';
import { callStateText } from '../model/call-state.js';
import { talkKeyLines, type TalkKeyCues } from '../model/talk-key-lines.js';
import { splitDestinationLabel } from '../model/destination.js';
import type { PillAgent } from '../model/agent-identity.js';
import { VoiceAgentIcons } from './VoiceAgentIcons.js';
import { VoiceModelTrigger, type VoiceModelTriggerProps } from './VoiceModelTrigger.js';
import { barsStateFor, type BarsState } from './VoiceBars.js';
import { VoicePillOpenButton } from './VoicePillOpenButton.js';
import { VoiceStatusLine, VoiceStatusMark } from './VoiceStatusMark.js';

export interface VoiceCallPillProps {
  state: SessionState;
  muted: boolean;
  /** `Tasks`, or `project - agent`. */
  destinationLabel: string;
  /** The pill sits in its own window, which the person moves by dragging the pill's body. */
  movesWindow?: boolean;
  dragging?: boolean;
  /** One coding-agent icon; model details are available on hover. Absent when no agent is known. */
  agent?: PillAgent | null;
  /** The lesson being taught: which step, out of how many are known so far. */
  lesson?: { step: number; total: number } | null;
  /** Ending the call failed. The call is still live, so say so and make End a retry. */
  endFailed?: boolean;
  /** Hands-free is locked, or what was just said was not heard. */
  talk?: TalkKeyCues;
  /** Where work goes can be changed: the destination becomes a button that opens the list. */
  picker?: { open: boolean; onToggle: () => void } | null;
  /** The agent can be changed: the agent mark becomes a button that opens the list of agents. */
  agentPicker?: { open: boolean; onToggle: () => void } | null;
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
 * Status and destination on the left; agent, model and call controls on the right.
 * The floating body opens Exec, with each control a separate pointer target. Dragging the body
 * moves its window. End is the solid button so it stays distinct from Mute. A destination picker
 * is always shown when offered; a passive destination is shown only when it differs from Tasks.
 */
export function VoiceCallPill({
  state, muted, destinationLabel, movesWindow = false, dragging = false, agent = null, lesson = null, endFailed = false, talk = NO_CUES, picker = null, agentPicker = null, modelPicker = null, onStopLesson, onOpenConsole, onWindowDrag, onMuteChange, onEnd,
}: VoiceCallPillProps): React.JSX.Element {
  const teaching = lesson !== null && !muted;
  const lines = talkKeyLines(state, muted, talk, talkKeysLabel());
  const text = endFailed ? 'End failed' : teaching ? `Teaching ${lesson.step} of ${lesson.total}` : lines.status ?? callStateText(state, muted);
  const endLabel = endFailed ? "Retry ending call. Couldn't end the call." : 'End call';
  const { labels } = useVoiceName();
  const { place, agent: agentLabel } = splitDestinationLabel(destinationLabel);
  const bars: BarsState = teaching ? 'speaking' : barsStateFor(state, muted);
  const showDestination = picker !== null || !(place === 'Tasks' && agentLabel === null);
  const opensConsole = movesWindow && onOpenConsole !== undefined;
  const nativeDrag = movesWindow && !opensConsole;
  const controls = opensConsole ? 'relative pointer-events-none [&_button]:pointer-events-auto' : '';
  return (
    <div
      role="group"
      aria-label={`${labels.call} Work goes to ${destinationLabel}.${endFailed ? " Couldn't end the call. Try ending it again." : ''}`}
      {...dragRegion(nativeDrag)}
      data-dragging={dragging}
      className={`voice-call-pill relative flex h-12 max-w-full select-none items-center gap-2 rounded-pill border border-border bg-floating-panel p-1 ${movesWindow ? 'w-full' : 'shrink-0'}`}
    >
      {opensConsole ? <VoicePillOpenButton onOpen={onOpenConsole} onDrag={onWindowDrag} dragging={dragging} /> : null}
      <VoiceStatusMark bars={bars} size="lg" arming={lines.arming} locked={lines.locked} unheard={lines.unheard} className={quiet(movesWindow)} />
      <div className={`relative flex min-w-0 flex-1 flex-col justify-center overflow-hidden ${picker !== null ? '-ml-1.5 pl-1.5' : ''} ${quiet(movesWindow)}`}>
        <div className="flex min-w-0 items-baseline gap-2 whitespace-nowrap">
          <VoiceStatusLine text={text} arming={lines.arming && !endFailed} className={endFailed ? 'text-danger' : 'text-foreground'} />
        </div>
        <div className="flex min-w-0 items-center whitespace-nowrap type-micro text-muted-foreground">
          {lines.detail !== null ? (
            <span className="truncate" data-testid="talk-key-hint">{lines.detail}</span>
          ) : showDestination && picker !== null ? (
            <button
              type="button"
              aria-haspopup="listbox"
              aria-expanded={picker.open}
              aria-label={`Change where work goes. Now ${destinationLabel}.`}
              title={`${destinationLabel}. Change where work goes.`}
              data-testid="destination-picker"
              onClick={picker.onToggle}
              className={`-ml-1.5 flex h-5 min-w-0 items-center gap-0.5 overflow-hidden rounded-pill px-1.5 text-left transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground motion-reduce:transition-none ${picker.open ? 'bg-muted text-foreground' : ''} ${focusRing} ${movesWindow ? 'pointer-events-auto' : ''}`}
            >
              <span className="truncate">{place}</span>
              <Icon icon={ChevronDownGlyph} size="xsm" color="inherit" className={picker.open ? 'rotate-180' : ''} />
            </button>
          ) : showDestination ? (
            <span
              className={`flex min-w-0 flex-1 items-baseline gap-1 overflow-hidden ${hoverable(nativeDrag)}`}
              title={destinationLabel}
              data-testid="destination"
              {...dragRegion(nativeDrag)}
            >
              <span className="truncate">{place}</span>
              {agentLabel === null ? null : <span className="max-w-full shrink-0 truncate">{agentLabel}</span>}
            </span>
          ) : null}
        </div>
      </div>
      {/* Only buttons intercept the body's click target; passive icons and gaps open Exec too. */}
      <div className={`-mr-1 ml-1 flex shrink-0 items-center gap-1 empty:hidden ${controls}`} data-testid="pill-tools">
        <div className="flex items-center gap-1 empty:hidden" data-testid="pill-config">
          <VoiceAgentIcons agent={agent} movesWindow={movesWindow} picker={agentPicker} />
          {modelPicker === null ? null : <VoiceModelTrigger {...modelPicker} movesWindow={movesWindow} />}
        </div>
      </div>
      <div className={`flex shrink-0 items-center gap-1 ${controls}`}>
        {lesson !== null && onStopLesson !== undefined ? (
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
      {dragging ? <span className="sr-only" role="status">Dragging voice controls. Release to place them in a screen corner.</span> : null}
    </div>
  );
}
