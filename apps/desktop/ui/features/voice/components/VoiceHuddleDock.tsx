import { useEffect, useRef, useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';

import { ChevronDownGlyph, MicGlyph, MuteGlyph, StopGlyph, XGlyph } from '../../../components/icons/index.js';
import type { CompanionChoice, CompanionDestination, CompanionModel, CompanionPick } from '../../../platform/tauri/companion.js';
import type { SessionState } from '../../../platform/tauri/event-contract.js';
import { modelEffortLabel } from '../../conversations/model-effort-public.js';
import type { PillAgent } from '../model/agent-identity.js';
import { callStateText } from '../model/call-state.js';
import { splitDestinationLabel } from '../model/destination.js';
import { VOICE_LABELS } from '../model/voice-labels.js';
import { talkKeysLabel } from '../runtime/useTalkKeyCues.js';
import { talkKeyLines, type TalkKeyCues } from '../model/talk-key-lines.js';
import { VoiceAgentIcons } from './VoiceAgentIcons.js';
import { barsStateFor, type BarsState } from './VoiceBars.js';
import { VoiceStatusLine, VoiceStatusMark } from './VoiceStatusMark.js';
import { VoiceDestinationMenu } from './VoiceDestinationMenu.js';
import { VoiceDockMenu } from './VoiceDockMenu.js';
import { destinationKind } from './VoiceDestinationIcon.js';
import { VoiceModelLabel, VoiceModelTrigger } from './VoiceModelTrigger.js';
import { VoiceAgentMenu, VoiceModelMenu, type ModelMenuView } from './VoicePickerPanels.js';

export interface VoiceHuddleDockProps {
  state: SessionState;
  muted: boolean;
  destinationLabel: string;
  agent?: PillAgent | null;
  lesson?: { step: number; total: number } | null;
  endFailed?: boolean;
  configurationPending?: boolean;
  configurationError?: string;
  /** Hands-free is locked, or what was just said was not heard. */
  talk?: TalkKeyCues;
  choices?: readonly CompanionDestination[];
  selectedPlaceId?: string | null;
  agents?: readonly CompanionChoice[];
  models?: readonly CompanionModel[];
  selectedModelId?: string | null;
  effort?: string | null;
  collapsed?: boolean;
  onExpandSidebar?: () => void;
  onChoose: (pick: CompanionPick) => void;
  onCreateBot?: () => void;
  onStopLesson?: () => void;
  onMuteChange: (muted: boolean) => void;
  onEnd: () => void;
}

type DockMenuKind = 'place' | 'agent' | 'model';

const focusRing =
  'outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-agent';
const baseButton =
  `flex size-7 shrink-0 items-center justify-center rounded-pill ${focusRing} `
  + 'transition-colors duration-(--duration-fast) motion-reduce:transition-none';
const collapsedButton =
  `flex size-8 shrink-0 items-center justify-center rounded-pill ${focusRing} `
  + 'transition-colors duration-(--duration-fast) motion-reduce:transition-none';
const neutral = `${baseButton} bg-muted text-foreground hover:bg-border-strong`;
const collapsedNeutral = `${collapsedButton} bg-muted text-foreground hover:bg-border-strong`;

const NO_CUES: TalkKeyCues = { handsFree: false, unheard: false };

/**
 * Slack-Huddle-style voice call card docked in the Console's left sidebar. In the expanded sidebar it
 * renders a two-row card with upward popovers for destination, agent, and model/effort; in the 52px
 * collapsed sidebar rail it renders a compact vertical mini-totem.
 */
export function VoiceHuddleDock({
  state, muted, destinationLabel, agent = null, lesson = null, endFailed = false, configurationPending = false, configurationError, talk = NO_CUES,
  choices = [], selectedPlaceId = null, agents = [], models = [], selectedModelId = null,
  effort = null, collapsed = false, onExpandSidebar, onChoose, onCreateBot, onStopLesson, onMuteChange, onEnd,
}: VoiceHuddleDockProps): React.JSX.Element {
  const [openMenu, setOpenMenu] = useState<DockMenuKind | null>(null);
  const [modelView, setModelView] = useState<ModelMenuView>('effort');
  const rootRef = useRef<HTMLDivElement>(null);
  const agentTrigger = useRef<HTMLButtonElement>(null);

  const teaching = lesson !== null && !muted;
  const lines = talkKeyLines(state, muted, talk, talkKeysLabel());
  const feedback = configurationPending ? 'Changing agent...' : configurationError ? `Couldn't change agent. ${configurationError}` : '';
  const text = endFailed ? 'End failed' : configurationPending ? 'Changing agent...' : configurationError ? "Couldn't change agent" : teaching ? `Teaching ${lesson.step} of ${lesson.total}` : lines.status ?? callStateText(state, muted);
  const statusDetail = `${text}${configurationError && !configurationPending ? `. ${configurationError}` : ''}${lines.detail ? `. ${lines.detail}` : ''}`;
  const endLabel = endFailed ? "Retry ending call. Couldn't end the call." : 'End call';
  const destinationChoice = choices.find(choice => choice.id === selectedPlaceId);
  const parsedLabel = splitDestinationLabel(destinationLabel);
  const { place, agent: agentLabel } = destinationChoice && destinationKind(destinationChoice) !== 'project'
    ? { place: destinationLabel, agent: null } : parsedLabel;
  const bars: BarsState = teaching ? 'speaking' : barsStateFor(state, muted);
  const mark = { bars, arming: lines.arming, locked: lines.locked, unheard: lines.unheard,
    botPreset: destinationKind(destinationChoice) === 'bot' ? destinationChoice?.appearance ?? 'slate' : undefined };
  const hasPlacePicker = choices.length > 0;
  const showDestination = hasPlacePicker || !(place === 'Tasks' && agentLabel === null);
  const currentModel = models.find((model) => model.id === selectedModelId)
    ?? (agent?.modelId ? models.find((model) => model.id === agent.modelId) : undefined);
  const groupLabel = `${VOICE_LABELS.call} Work goes to ${destinationLabel}.${endFailed ? " Couldn't end the call. Try ending it again." : ''}${feedback ? ` ${feedback}` : ''}`;

  useEffect(() => {
    if (
      collapsed
      || (openMenu === 'place' && !hasPlacePicker)
      || (openMenu === 'agent' && agents.length === 0)
      || (openMenu === 'model' && currentModel === undefined)
    ) {
      setOpenMenu(null);
    }
  }, [collapsed, openMenu, hasPlacePicker, agents.length, currentModel]);

  const toggleMenu = (kind: DockMenuKind): void => {
    setModelView('effort');
    setOpenMenu((current) => (current === kind ? null : kind));
  };
  const pickAndClose = (kind: DockMenuKind, id: string): void => {
    setOpenMenu(null);
    if (kind === 'agent') agentTrigger.current?.focus();
    onChoose({ kind, id });
  };

  const renderControls = (placement?: 'end'): React.JSX.Element => {
    const btn = placement ? collapsedButton : baseButton;
    const mutedStyle = placement ? collapsedNeutral : neutral;
    return (
      <>
        {lesson !== null && onStopLesson !== undefined ? (
          <Tooltip content="Stop the lesson" {...(placement ? { placement } : {})} hasHoverIndication={false}>
            <button type="button" className={mutedStyle} aria-label="Stop the lesson" onClick={onStopLesson}>
              <Icon icon={StopGlyph} size="sm" color="inherit" />
            </button>
          </Tooltip>
        ) : null}
        <Tooltip content={muted ? 'Unmute microphone' : 'Mute microphone'} {...(placement ? { placement } : {})} hasHoverIndication={false}>
          <button
            type="button"
            className={muted ? `${btn} bg-danger/15 text-danger hover:bg-danger/25` : mutedStyle}
            aria-label={muted ? 'Unmute microphone' : 'Mute microphone'}
            aria-pressed={muted}
            onClick={() => onMuteChange(!muted)}
          >
            <Icon icon={muted ? MuteGlyph : MicGlyph} size="sm" color="inherit" />
          </button>
        </Tooltip>
        <Tooltip content={endLabel} {...(placement ? { placement } : {})} hasHoverIndication={false}>
          <button type="button" className={`${btn} bg-danger text-destructive-foreground hover:bg-danger/85`} aria-label={endLabel} onClick={onEnd}>
            <Icon icon={XGlyph} size="sm" color="inherit" />
          </button>
        </Tooltip>
      </>
    );
  };

  if (collapsed) {
    return (
      <div role="group" aria-label={groupLabel} aria-busy={configurationPending || undefined} title={configurationError} data-testid="voice-huddle-collapsed" className="flex w-full select-none flex-col items-center gap-2 px-2">
        {onExpandSidebar !== undefined ? (
          <Tooltip content={`${statusDetail} - ${destinationLabel}. Expand sidebar`} placement="end" hasHoverIndication={false}>
            <button type="button" data-testid="voice-huddle-expand" aria-label="Expand sidebar" title={`${statusDetail} - ${destinationLabel}. Expand sidebar`} onClick={onExpandSidebar} className={`rounded-pill ${focusRing}`}>
              <VoiceStatusMark {...mark} size="md" className="transition-colors duration-(--duration-fast) hover:bg-primary/25 motion-reduce:transition-none" />
            </button>
          </Tooltip>
        ) : (
          <VoiceStatusMark {...mark} size="md" />
        )}
        <span className="sr-only" role="status">{statusDetail}{lines.arming ? '. Keep holding to lock' : ''}{lines.locked ? '. Hands-free' : ''}</span>
        {renderControls('end')}
      </div>
    );
  }

  const showTools = agent !== null || agents.length > 0 || currentModel !== undefined;
  const showBottomRow = showDestination || showTools || lines.detail !== null;
  return (
    <div ref={rootRef} className="relative w-full select-none">
      {openMenu !== null ? (
        <VoiceDockMenu anchor={rootRef} onClose={() => setOpenMenu(null)}>
          {openMenu === 'place' && hasPlacePicker ? (
            <VoiceDestinationMenu choices={choices} selectedId={selectedPlaceId} onChoose={(id) => pickAndClose('place', id)} onCreateBot={onCreateBot ? () => { setOpenMenu(null); onCreateBot(); } : undefined} />
          ) : openMenu === 'agent' && agents.length > 0 ? (
            <VoiceAgentMenu agents={agents} selectedId={agent?.harnessId ?? null} onChoose={(id) => pickAndClose('agent', id)} />
          ) : openMenu === 'model' && currentModel !== undefined ? (
            <VoiceModelMenu models={models} selectedId={currentModel.id} effort={effort} view={modelView} onViewChange={setModelView} onChooseModel={(id) => pickAndClose('model', id)} onChooseEffort={(id) => onChoose({ kind: 'effort', id })} />
          ) : null}
        </VoiceDockMenu>
      ) : null}
      <div role="group" aria-label={groupLabel} aria-busy={configurationPending || undefined} title={configurationError} data-testid="voice-huddle-dock" className="flex w-full flex-col gap-1.5">
        <div className="flex min-w-0 items-center gap-2">
          <VoiceStatusMark {...mark} size="sm" />
          <VoiceStatusLine text={text} arming={lines.arming && !endFailed && !feedback} className={`flex-1 ${endFailed || (configurationError && !configurationPending) ? 'text-danger' : 'text-foreground'}`} />
          <div className="flex shrink-0 items-center gap-1">{renderControls()}</div>
        </div>
        {showBottomRow ? (
          <div className="flex min-w-0 items-center justify-between gap-2">
            <div className="flex min-w-0 flex-1 items-center whitespace-nowrap type-micro text-muted-foreground">
              {lines.detail !== null && !hasPlacePicker ? (
                <span className="truncate" data-testid="talk-key-hint">{lines.detail}</span>
              ) : hasPlacePicker ? (
                <button
                  type="button"
                  aria-haspopup="listbox"
                  aria-expanded={openMenu === 'place'}
                  aria-label={`Change where work goes. Now ${destinationLabel}.`}
                  title={`${destinationLabel}. Change where work goes.${lines.detail ? ` ${lines.detail}` : ''}`}
                  data-testid="destination-picker"
                  onClick={() => toggleMenu('place')}
                  className={`-ml-1.5 flex h-7 min-w-0 items-center gap-1 overflow-hidden rounded-pill px-1.5 text-left type-caption transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground motion-reduce:transition-none ${openMenu === 'place' ? 'bg-muted text-foreground' : ''} ${focusRing}`}
                >
                  <span className="truncate">{place}</span>
                  <Icon icon={ChevronDownGlyph} size="xsm" color="inherit" className={`shrink-0 ${openMenu === 'place' ? 'rotate-180' : ''}`} />
                  {lines.detail ? <span className="sr-only" data-testid="talk-key-hint">{lines.detail}</span> : null}
                </button>
              ) : showDestination ? (
                <span className="flex min-w-0 flex-1 items-baseline gap-1 overflow-hidden" title={destinationLabel} data-testid="destination">
                  <span className="truncate">{place}</span>
                </span>
              ) : null}
            </div>
            {showTools ? (
              <div className="flex shrink-0 items-center gap-1" data-testid="pill-tools">
                <div className="flex shrink-0 items-center gap-1" data-testid="pill-config">
                  <VoiceAgentIcons agent={agent} compact picker={agents.length > 0 ? { open: openMenu === 'agent', triggerRef: agentTrigger, onToggle: () => toggleMenu('agent') } : null} />
                </div>
                {currentModel !== undefined ? (
                  <VoiceModelTrigger open={openMenu === 'model'} onToggle={() => toggleMenu('model')} modelName={currentModel.name} efforts={currentModel.efforts ?? []} effort={effort} effortLabel={effort ? modelEffortLabel(effort) : null} />
                ) : agent?.modelName ? <VoiceModelLabel modelName={agent.modelName} /> : null}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
