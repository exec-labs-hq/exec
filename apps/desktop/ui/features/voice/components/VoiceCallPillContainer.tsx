import { useCallback, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';

import { formatHarnessName, readLastChatAgent, useReadyHarnesses } from '../../agents/public.js';
import { useOnboardingActive } from '../../onboarding/public.js';
import type { HarnessModel } from '../../../../../../packages/core/src/harness-host/protocol.js';
import type { CompanionPick } from '../../../platform/tauri/companion.js';
import type { ErrorPayload, SessionState } from '../../../platform/tauri/event-contract.js';
import { voiceProjectAgentGet, type ProjectVoiceAgent } from '../../../platform/tauri/voice-project-agent.js';
import {
  destinationLabel,
  resolveProjectAgent,
  voiceDestinationKey,
  type AgentChoice,
  type ProjectOption,
  type ReadyAgent,
  type VoiceDestination,
} from '../model/destination.js';
import { placeChoices, selectedPlaceId } from '../model/place-choices.js';
import { pillAgent } from '../model/agent-identity.js';
import { isLiveVoiceState } from '../hooks/useVoiceRuntime.js';
import { useCompanionPill } from '../runtime/useCompanionPill.js';
import { publishEffectiveAgent } from '../runtime/voice-effective-agent.js';
import { useVoiceAgentPicker } from '../runtime/useVoiceAgentPicker.js';
import { useVoiceDockMode } from '../runtime/useVoiceDockMode.js';
import { useTalkKeyCues } from '../runtime/useTalkKeyCues.js';
import { useVoiceLauncherPreference } from '../runtime/useVoiceLauncherPreference.js';
import { VoiceHuddleDock } from './VoiceHuddleDock.js';
import { VoiceUnconfiguredDock } from './VoiceUnconfiguredDock.js';
import { usePersonalDestinations } from '../runtime/usePersonalDestinations.js';
import { useVoiceEngineChange } from '../runtime/useVoiceEngineChange.js';
import { pillErrorSummary, resolvePillCallError } from '../model/voice-error-copy.js';

/** Long enough to read the message and reach its button; it also waits while the notice is held. */
const PILL_TRANSIENT_ERROR_MS = 8_000;

export interface VoiceCallPillContainerProps {
  accountId?: string | null;
  callSessionId?: string | null;
  personalRevision?: unknown;
  sessionState: SessionState;
  muted: boolean;
  destination: VoiceDestination;
  /** The projects voice can reach. The pill offers them, with Tasks, as places to send work. */
  projects: readonly ProjectOption[];
  /** The project that is open, if any. */
  open: { repositoryId: string; repositoryName: string } | null;
  /** The agent of the chat open in the project, which voice continues by default. */
  openChatAgent: AgentChoice | null;
  agentPick: AgentChoice | null;
  /** A prepared chat already resolves its agent and model. */
  sessionAgent?: AgentChoice | null;
  /**
   * The Tasks agent exactly as Tasks admission reads it: the open Task's agent, else the home
   * composer's agent. Only used while the destination is Tasks.
   */
  tasksAgent: { openTask: AgentChoice | null; home: AgentChoice | null };
  /** The lesson being taught, if any. */
  lesson: { step: number; total: number } | null;
  /** The kind of the current voice error, if any. Only `voice_end_failed` is shown on the pill. */
  errorKind?: string | null;
  /** Full voice error payload so the floating pill can explain failures when Exec is in the background. */
  error?: ErrorPayload | null;
  onRetryVoice?: () => void;
  onDismissError?: () => void;
  onOpenPermissions?: () => void;
  onOpenGeneralSettings?: () => void;
  /** Whether the Console's left sidebar is currently expanded. */
  sidebarOpen?: boolean;
  /** Expands the Console's left sidebar when a call starts or the collapsed dock is clicked. */
  onExpandSidebar?: () => void;
  /** True when a full-window overlay covers the Console sidebar. */
  overlayCovered?: boolean;
  onStopLesson: () => void;
  /** A place picked on the pill. It is always one this component offered. */
  onChooseDestination: (destination: VoiceDestination) => void;
  /** A model picked on the pill: the agent and model that do the work from now on. */
  onChooseAgent: (agent: AgentChoice) => void | Promise<void>;
  /** Read one agent's model catalog, as the Composer does when that agent is selected. */
  loadModels: (harnessId: string) => Promise<readonly HarnessModel[]>;
  /** Open Exec was pressed on the pill: show the conversation the spoken request went to. */
  onOpenConsole: () => void;
  onCreateBot?: () => void;
  onMuteChange: (muted: boolean) => void;
  onEnd: () => void;
  /** False while voice remains locked before sign-in or onboarding completion. */
  companionEnabled?: boolean;
  launcherAvailable?: boolean;
  onStart?: () => Promise<boolean | void>;
}

/** Coordinates the native corner widget and live controls, including the optional sidebar mode. */
export function VoiceCallPillContainer(props: VoiceCallPillContainerProps): React.JSX.Element | null {
  const { destination, open, openChatAgent, agentPick, tasksAgent, sessionState } = props;
  const onboarding = useOnboardingActive();
  const active = !onboarding && props.companionEnabled !== false;
  const live = isLiveVoiceState(sessionState);
  const configuration = useVoiceEngineChange(JSON.stringify([props.accountId, props.callSessionId, voiceDestinationKey(destination), live]), props.onChooseAgent);
  const personalId = destination.kind === 'tasks' ? destination.conversationId ?? null : null;
  const personal = usePersonalDestinations(props.accountId ?? null, personalId, live, props.personalRevision);
  const { items } = useReadyHarnesses();
  const launcher = useVoiceLauncherPreference();
  const ready = useMemo<ReadyAgent[]>(() => items.map((item) => ({
    harnessId: item.harnessId,
    name: item.displayName || formatHarnessName(item.harnessId),
    models: item.models.map((model) => model.id),
  })), [items]);

  const projectId = destination.kind === 'project' ? destination.repositoryId : null;
  // Tagged with its project so a destination switch never renders the previous project's lookup.
  const [saved, setSaved] = useState<{ projectId: string; status: 'ok' | 'failed'; value: ProjectVoiceAgent | null } | null>(null);
  useEffect(() => {
    setSaved(null);
    if (!projectId) return;
    let current = true;
    voiceProjectAgentGet(projectId)
      .then((value) => { if (current) setSaved({ projectId, status: 'ok', value }); })
      .catch(() => { if (current) setSaved({ projectId, status: 'failed', value: null }); });
    return () => { current = false; };
  }, [projectId]);
  const savedFor = saved !== null && saved.projectId === projectId ? saved : null;

  // The open chat's agent only speaks for the project that is open, not for another one picked.
  const chatAgent = open !== null && projectId === open.repositoryId ? openChatAgent : null;
  const tasks = destination.kind === 'tasks';
  // Read fresh on every render, like admission does, and key the memo on its values.
  const last = readLastChatAgent();
  const lastHarness = last?.harnessId;
  const lastModel = last?.modelId;
  const pick = agentPick ?? (tasks ? tasksAgent.home : null);
  // Admission reads the saved agent only when neither a pick nor the open chat names one. Until that
  // lookup has answered for this project (or if it failed), no agent is claimed rather than a guessed one.
  const awaitingSaved = !tasks && pick === null && chatAgent === null && savedFor?.status !== 'ok';
  const resolution = useMemo(() => resolveProjectAgent({
    // Tasks dispatch resolves its own home agent; an open Task keeps its own agent without a readiness check.
    pick,
    openChat: chatAgent,
    saved: savedFor?.value ? { harnessId: savedFor.value.harnessId, modelId: savedFor.value.modelId } : null,
    last: lastHarness ? { harnessId: lastHarness, modelId: lastModel ?? null } : null,
    ready,
  }), [pick, chatAgent, savedFor, lastHarness, lastModel, ready]);
  const currentTask = tasks && personalId && personal.selected
    ? { harnessId: personal.selected.harnessId, modelId: personal.selected.modelId } : null;
  const keepTask = currentTask && (!agentPick || (agentPick.harnessId === currentTask.harnessId
    && (agentPick.modelId === null || agentPick.modelId === currentTask.modelId)));
  const agent: AgentChoice | null = props.sessionAgent ?? (personalId
    ? keepTask ? currentTask : agentPick ?? currentTask : pick?.kind === 'terminal' ? pick : keepTask ? currentTask
      : awaitingSaved ? null : resolution.kind === 'agent' ? resolution.agent : null);
  const agentKind = agent?.kind;
  const agentHarness = agent?.harnessId;
  const agentModel = agent?.modelId;
  // The voice tools read this, so a spoken effort lands on the agent and model shown here.
  useEffect(() => {
    publishEffectiveAgent({ agent: agentHarness ? { ...(agentKind ? { kind: agentKind } : {}), harnessId: agentHarness, modelId: agentModel ?? null } : null, fixed: false });
    return () => publishEffectiveAgent({ agent: null, fixed: false });
  }, [agentKind, agentHarness, agentModel, personalId]);
  const models = useVoiceAgentPicker(items, agent, configuration.choose, props.loadModels, live, personalId !== null);
  const offer = configuration.pending ? null : models.offer;
  const agentName = agent?.kind === 'terminal' ? models.terminalName : (agent
    ? ready.find((item) => item.harnessId === agent.harnessId)?.name ?? formatHarnessName(agent.harnessId)
    : null);

  // One dedicated window stays visible above the Console, Settings and other applications.
  const endFailed = live && props.errorKind === 'voice_end_failed';
  const label = personalId ? personal.selected?.title ?? (personal.status === 'loading' ? 'Loading bot' : 'Unavailable bot') : destinationLabel(destination, agentName);
  // What the pill offers is decided here, and a pick is turned back into a destination here, so a
  // place the pill was never sent can never be chosen.
  const places = useMemo(() => placeChoices(props.projects, open, destination, personal.items), [props.projects, open, destination, personal.items]);
  const selected = selectedPlaceId(places, destination);
  const { onChooseDestination } = props;
  const choosePlace = useCallback((id: string): void => {
    const place = places.find((candidate) => candidate.id === id);
    if (place) onChooseDestination(place.destination);
  }, [places, onChooseDestination]);
  const choices = useMemo(() => places.map(({ destination: _destination, ...choice }) => choice), [places]);
  // An explicit agent or model pick applies to the next request; admitted work keeps its own owner.
  const identity = pillAgent(agent?.kind === 'terminal' && models.terminalName === null ? null : agent, agentName, models.modelName);
  const onChoose = useCallback((pick: CompanionPick): void => {
    if (pick.kind === 'place') choosePlace(pick.id);
    else if (!configuration.pending) models.choose(pick);
  }, [choosePlace, models.choose, configuration.pending]);
  const talk = useTalkKeyCues();
  const { docked, consoleVisible, portalTarget, handleOpenConsole } = useVoiceDockMode({
    live,
    sidebarOpen: props.sidebarOpen ?? true,
    overlayCovered: props.overlayCovered ?? false,
    ...(props.onExpandSidebar ? { onExpandSidebar: props.onExpandSidebar } : {}),
    onOpenConsole: props.onOpenConsole,
  });
  const pillError = resolvePillCallError(props.error, sessionState, live);
  const callError = !consoleVisible && pillError ? pillError.message : null;
  const errorKind = pillError?.kind;
  const dockedUnconfigured = consoleVisible && pillError?.kind === 'voice_not_configured' && portalTarget !== null;
  const visibleError = (!consoleVisible && pillError) || (dockedUnconfigured ? pillError : null);
  const { onDismissError, onRetryVoice, onOpenPermissions, onOpenGeneralSettings } = props;
  // The pointer or focus is on the notice (docked here, or floating in the companion window).
  const [errorHeld, setErrorHeld] = useState(false);
  useEffect(() => {
    if (!visibleError?.transient || !onDismissError || errorHeld) return undefined;
    const timer = setTimeout(() => onDismissError(), PILL_TRANSIENT_ERROR_MS);
    return () => clearTimeout(timer);
  }, [visibleError, onDismissError, errorHeld]);
  useEffect(() => { if (!visibleError) setErrorHeld(false); }, [visibleError]);
  const handlePillRetry = useCallback((): void => {
    if (visibleError) {
      if (visibleError.kind === 'dictation_settings_syncing') return;
      const summary = pillErrorSummary(visibleError.message, visibleError.kind);
      if (summary.opensSettings) {
        if (onOpenGeneralSettings) onOpenGeneralSettings();
        else {
          handleOpenConsole();
          onOpenPermissions?.();
        }
        return;
      }
      if (summary.opensPermissions && onOpenPermissions) {
        handleOpenConsole();
        onOpenPermissions();
        return;
      }
    }
    onRetryVoice?.();
  }, [visibleError, onOpenGeneralSettings, onOpenPermissions, handleOpenConsole, onRetryVoice]);
  useCompanionPill(
    active && live && !docked
      ? {
        sessionState, muted: props.muted, destination: label,
        ...(configuration.pending ? { configurationPending: true } : {}),
        ...(configuration.error ? { configurationError: configuration.error } : {}),
        ...(endFailed ? { endFailed } : {}), ...(identity ? { agent: identity } : {}), ...(props.lesson ? { lesson: props.lesson } : {}),
        choices, ...(selected === undefined ? {} : { selected }),
        ...(offer ?? {}),
      }
      : active && callError !== null
        ? {
          sessionState: 'error', muted: props.muted, destination: label, callError,
          ...(errorKind === 'voice_not_configured' || errorKind === 'dictation_settings_syncing' ? { callErrorKind: errorKind } : {}),
        }
        : null,
    {
      onMuteChange: props.onMuteChange, onEnd: props.onEnd, onStopLesson: props.onStopLesson,
      onOpenConsole: handleOpenConsole, onChoose,
      onRetryVoice: handlePillRetry,
      onHoldError: setErrorHeld,
      ...(onDismissError ? { onDismissError } : {}),
      ...(props.onCreateBot ? { onOpenBots: props.onCreateBot } : {}),
      ...(props.onStart ? { onStart: props.onStart } : {}),
    },
    active && !live && callError === null && !dockedUnconfigured && props.launcherAvailable === true && launcher.enabled,
    models.waiting,
  );
  if (docked && portalTarget !== null) {
    return createPortal(
      <VoiceHuddleDock
        state={sessionState}
        muted={props.muted}
        destinationLabel={label}
        agent={identity}
        lesson={props.lesson}
        endFailed={endFailed}
        configurationPending={configuration.pending}
        configurationError={configuration.error ?? undefined}
        talk={talk}
        choices={choices}
        selectedPlaceId={selected ?? null}
        agents={offer && 'agents' in offer ? offer.agents ?? [] : []}
        models={offer?.models ?? []}
        selectedModelId={offer?.model ?? null}
        effort={offer?.effort ?? null}
        collapsed={props.sidebarOpen === false}
        {...(props.onExpandSidebar ? { onExpandSidebar: props.onExpandSidebar } : {})}
        onChoose={onChoose}
        {...(props.onCreateBot ? { onCreateBot: props.onCreateBot } : {})}
        onStopLesson={props.onStopLesson}
        onMuteChange={props.onMuteChange}
        onEnd={props.onEnd}
      />,
      portalTarget,
    );
  }
  if (dockedUnconfigured && pillError !== null) {
    return createPortal(
      <VoiceUnconfiguredDock
        sidebarOpen={props.sidebarOpen !== false}
        destinationLabel={label}
        message={pillError.message}
        onOpenSettings={handlePillRetry}
        onDismiss={onDismissError ?? props.onEnd}
        onHeldChange={setErrorHeld}
        onMuteChange={props.onMuteChange}
      />,
      portalTarget,
    );
  }

  return null;
}
