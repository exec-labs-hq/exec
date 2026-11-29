import { useEffect, useMemo, useRef } from 'react';

import { on } from '../../../platform/tauri/events.js';
import { harnessPersonalIdentityGet } from '../../../platform/tauri/harness/personal-identity.js';
import { voiceToolResult } from '../../../platform/tauri/voice.js';
import { formatHarnessName, useReadyHarnesses } from '../../agents/public.js';
import { launchableSelectorTerminals, useTerminalAgentCatalog } from '../../terminal/public.js';
import { createLoopFromVoice } from '../../loops/public.js';
import { setModelEffort } from '../../conversations/model-effort-public.js';
import type { HarnessModel } from '../../../../../../packages/core/src/harness-host/protocol.js';
import { isOnboardingActive } from '../../onboarding/public.js';
import { voiceDestinationKey, type ReadyAgent, type VoiceDestination, type AgentChoice, type ProjectOption } from '../model/destination.js';
import { runVoiceTool, type VoiceToolContext } from '../model/voice-tools.js';
import { resolveVoiceLoopCall, type ParsedVoiceLoopCall } from '../model/voice-loop-target.js';
import { resolveOpen } from '../model/voice-open.js';
import { catalogTarget, ensureCatalog, knownModels, toVoiceModel } from './voice-catalogs.js';
import { readEffectiveAgent } from './voice-effective-agent.js';
import { AGENT_CALL_LIMIT, AGENT_CALL_LIMIT_REACHED, AGENT_CHANGE_FAILED, runAgentChoice } from './voice-agent-choice.js';
import { useSpokenDestinations } from './useSpokenDestinations.js';

export interface UseVoiceToolsOptions {
  accountId?: string | null;
  selectionRevision?: number;
  callLive?: boolean;
  /** The live call's id. A new call starts a new budget and never inherits an old call's outcomes. */
  callSessionId?: string | null;
  destination: VoiceDestination;
  projects: readonly ProjectOption[];
  agentPick: AgentChoice | null;
  chooseDestination: (destination: VoiceDestination) => void;
  chooseAgent: (agent: AgentChoice | null, repositoryId: string) => void;
  /** Choose the agent and model when no project is the destination (Tasks), as the pill does. */
  pickAgent: (agent: AgentChoice) => void | Promise<void>;
  /** Read one agent's model catalog, as the Composer does. */
  loadModels: (harnessId: string) => Promise<readonly HarnessModel[]>;
  /** Bring the Console forward on a route. */
  showRoute: (route: string) => Promise<void>;
  /** Show the task the latest spoken request went to. False when there is none yet. */
  showLatestTask: () => boolean;
  /** Stop the newest spoken request on this call that is still running. */
  stopRequest: () => Promise<Record<string, unknown>>;
  /** Add the person's idea to the newest spoken request that is still running. */
  steerRequest: (idea: string) => Promise<Record<string, unknown>>;
}

const LOOP_FAILED = "Couldn't create the Loop right now. Try again.";
const LOOP_AGENT_CHANGED = 'The call changed while preparing this Loop. Try again.';
const LOOP_AGENT_UNCONFIRMED = 'The agent for this Loop could not be confirmed. Choose it again, then retry.';
const NO_TASK_YET = 'Nothing has been asked for on this call yet, so there is no task to show.';
const COULDNT_OPEN = "Couldn't open that right now. Try again.";
const NO_IDEA = 'There was no idea to pass on. Ask what they would like changed.';

/**
 * Answers the functions the voice model calls: switching project, choosing an agent, listing what
 * exists. They act on the same state the call pill shows, so a spoken change and a
 * clicked one can never disagree, and each is answered exactly once.
 */
export function useVoiceTools(options: UseVoiceToolsOptions): void {
  const { items } = useReadyHarnesses();
  const { items: terminals, managed: managedTerminals } = useTerminalAgentCatalog();
  const ready = useMemo<ReadyAgent[]>(() => [...items.map((item) => ({
    harnessId: item.harnessId,
    name: item.displayName || formatHarnessName(item.harnessId),
    models: item.models.map((model) => model.id),
  })), ...launchableSelectorTerminals({ items: terminals, managed: managedTerminals }).map((agent) => ({
    kind: 'terminal' as const, harnessId: agent.id, name: `${agent.displayName} (Terminal)`, models: [],
  }))], [items, terminals, managedTerminals]);

  // Always read the newest state: a call lasts far longer than one render. The context is the
  // working copy the tools update, rebuilt on every render, which by then includes what they did.
  const context: VoiceToolContext = {
    destination: options.destination,
    projects: options.projects,
    ready,
    agentPick: options.agentPick,
    chooseDestination: options.chooseDestination,
    chooseAgent: (agent) => applyAgent(context, agent),
    setEffort: setModelEffort,
  };
  /** Selects on the context's own destination; resolves when a native selection has actually landed. */
  function applyAgent(target: VoiceToolContext, agent: AgentChoice | null): void | Promise<void> {
    if (target.destination.kind === 'project') return options.chooseAgent(agent, target.destination.repositoryId);
    if (agent) return options.pickAgent(agent);
  }
  const latest = useRef(context);
  latest.current = context;
  const prepareContext = (name: string, args: Record<string, unknown>): VoiceToolContext | Promise<VoiceToolContext> => {
    const target = refresh(latest.current);
    const botId = (name === 'choose_agent' || name === 'list_options') && target.destination.kind === 'tasks'
      ? target.destination.conversationId ?? null : null;
    const loadCatalog = (current: VoiceToolContext, botAgent?: AgentChoice | null): VoiceToolContext | Promise<VoiceToolContext> => {
      const harnessId = catalogTarget(name, args, current);
      const item = inventory.current.find((entry) => entry.harnessId === harnessId);
      return item && knownModels(item).length === 0
        ? ensureCatalog(item, loadModels.current).then(() => refresh(latest.current, botAgent))
        : current;
    };
    if (!botId) return loadCatalog(target);
    return harnessPersonalIdentityGet(botId).catch(() => null).then((resolved) => {
      const botAgent = resolved?.ok ? { harnessId: resolved.identity.harnessId, modelId: resolved.identity.modelId } : null;
      return loadCatalog(refresh(latest.current, botAgent), botAgent);
    });
  };
  const handleDestinationTool = useSpokenDestinations(latest, { ...options, prepareContext });
  const destinationTools = useRef(handleDestinationTool);
  destinationTools.current = handleDestinationTool;
  const inventory = useRef(items);
  inventory.current = items;
  const loadModels = useRef(options.loadModels);
  loadModels.current = options.loadModels;
  /** What the pill shows and the catalogs now known, read when a call arrives and not when it last rendered. */
  const refresh = (target: VoiceToolContext, botAgent?: AgentChoice | null): VoiceToolContext => {
    const shown = readEffectiveAgent();
    target.effective = botAgent ?? shown.agent;
    target.agentFixed = botAgent ? false : shown.fixed;
    // An agent-only pick that continues a Task keeps that Task's actual model, including for effort.
    if (target.destination.kind === 'tasks' && target.agentPick?.modelId === null
      && target.agentPick.harnessId === target.effective?.harnessId) target.agentPick = target.effective;
    target.ready = target.ready.map((agent) => {
      const models = knownModels(inventory.current.find((item) => item.harnessId === agent.harnessId));
      return models.length === 0 ? agent : { ...agent, models: models.map((model) => model.id), catalog: models.map(toVoiceModel) };
    });
    return target;
  };
  const actions = useRef(options);
  actions.current = options;
  /** The account and call a spoken change belongs to; its budget and outcomes live and die with it. */
  const generation = (): string => JSON.stringify([actions.current.accountId, actions.current.callSessionId]);
  /** What a spoken change began under. The destination is its identity, never its object. */
  const readScope = () => ({
    generation: generation(), revision: actions.current.selectionRevision,
    destination: voiceDestinationKey(latest.current.destination),
  });
  const sameScope = (scope: ReturnType<typeof readScope>): boolean => actions.current.callLive !== false
    && scope.generation === generation() && scope.revision === actions.current.selectionRevision
    && scope.destination === voiceDestinationKey(latest.current.destination);

  useEffect(() => {
    let live = true;
    // A repeated delivery of one call reuses the first outcome instead of creating a second Loop.
    const loopCalls = new Map<string, Promise<Record<string, unknown>>>();
    let agentBudget = { generation: generation(), calls: new Map<string, Promise<Record<string, unknown>>>() };
    let projectChoiceVersion = 0;
    let pendingProjectChoice: {
      scope: ReturnType<typeof readScope>;
      version: number;
      result: Promise<Record<string, unknown>>;
      pick: () => AgentChoice | null;
    } | null = null;
    const stops: Array<() => void> = [];
    const keep = (stop: () => void): void => {
      if (live) stops.push(stop);
      else stop();
    };
    const answer = (callId: string, output: unknown): void => {
      void voiceToolResult(callId, output).catch(() => undefined);
    };
    const startLoop = ({ target, ...rest }: ParsedVoiceLoopCall, callId: string): Promise<Record<string, unknown>> =>
      createLoopFromVoice({
        repositoryId: target.project.repositoryId,
        projectName: target.project.repositoryName,
        harnessId: target.agent.harnessId,
        agentName: target.agent.name,
        modelId: target.modelId,
        requestId: `voice-loop-start:${callId}`,
        ...rest,
      });

    void on('voice:tool_call', ({ callId, name, arguments: raw }) => {
      if (isOnboardingActive()) { answer(callId, { ok: false, note: 'Setup is still open. Ask again once setup finishes.' }); return; }
      if (destinationTools.current({ callId, name, arguments: raw })) return;
      if (name === 'create_loop') {
        if (actions.current.callLive === false) return;
        const owner = generation();
        let outcome = loopCalls.get(callId);
        if (!outcome) {
          const args = parseArguments(raw);
          const pending = pendingProjectChoice;
          if (pending && sameScope(pending.scope)) {
            // A batched Loop request must see the preceding choice, including a slow catalog read.
            const intended = latest.current;
            outcome = pending.result.then((selection) => {
              if (!live || generation() !== owner || actions.current.callLive === false || projectChoiceVersion !== pending.version
                || voiceDestinationKey(latest.current.destination) !== pending.scope.destination) {
                return { ok: false, error: LOOP_AGENT_CHANGED };
              }
              if (selection.ok !== true) return { ok: false, error: LOOP_AGENT_UNCONFIRMED };
              const parsed = resolveVoiceLoopCall(args, { ...intended, ready: refresh(latest.current).ready, agentPick: pending.pick() });
              return parsed.ok ? startLoop(parsed.value, callId) : parsed.output;
            });
          } else {
            const parsed = resolveVoiceLoopCall(args, latest.current);
            if (!parsed.ok) {
              answer(callId, parsed.output);
              return;
            }
            outcome = startLoop(parsed.value, callId);
          }
          loopCalls.set(callId, outcome);
        }
        void outcome
          .catch((): Record<string, unknown> => ({ ok: false, error: LOOP_FAILED }))
          .then((result) => {
            if (live && owner === generation()) answer(callId, result);
          });
        return;
      }
      if (name === 'open') {
        const resolved = resolveOpen(parseArguments(raw), latest.current.projects);
        if (!resolved.ok) answer(callId, resolved.output);
        else if (resolved.target.kind === 'latest_task') {
          answer(callId, actions.current.showLatestTask() ? { ok: true, shows: 'the latest task' } : { ok: false, error: NO_TASK_YET });
        } else {
          const { route, shows } = resolved.target;
          void actions.current.showRoute(route).then(() => ({ ok: true, shows }), () => ({ ok: false, error: COULDNT_OPEN }))
            .then((output) => { if (live) answer(callId, output); });
        }
        return;
      }
      if (name === 'steer_task') {
        const idea = parseArguments(raw).idea;
        const said = typeof idea === 'string' ? idea.trim() : '';
        const outcome = said === '' ? Promise.resolve({ ok: false, error: NO_IDEA }) : actions.current.steerRequest(said);
        void outcome.then((output) => { if (live) answer(callId, output); });
        return;
      }
      if (name === 'stop_task') {
        void actions.current.stopRequest().then((output) => { if (live) answer(callId, output); });
        return;
      }
      const args = parseArguments(raw);
      if (name === 'choose_agent') {
        if (agentBudget.generation !== generation()) agentBudget = { generation: generation(), calls: new Map() };
        const { calls: agentCalls } = agentBudget;
        let outcome = agentCalls.get(callId);
        if (!outcome) {
          if (actions.current.callLive === false) return;
          if (agentCalls.size >= AGENT_CALL_LIMIT) {
            answer(callId, { ok: false, error: AGENT_CALL_LIMIT_REACHED });
            return;
          }
          const scope = readScope();
          const projectVersion = latest.current.destination.kind === 'project' ? ++projectChoiceVersion : null;
          let committed = latest.current.agentPick;
          const run = (prepared: VoiceToolContext) => runAgentChoice({
            args,
            context: prepared,
            apply: (agent) => applyAgent(prepared, agent),
            setEffort: prepared.setEffort,
            current: () => live && sameScope(scope) && (projectVersion === null || projectVersion === projectChoiceVersion),
            commit: (agent) => {
              committed = agent;
              if (voiceDestinationKey(latest.current.destination) === scope.destination) latest.current.agentPick = agent;
            },
          });
          const prepared = prepareContext(name, args);
          outcome = (prepared instanceof Promise ? prepared.then(run) : run(prepared))
            .catch((): Record<string, unknown> => ({ ok: false, error: AGENT_CHANGE_FAILED }));
          if (projectVersion !== null) pendingProjectChoice = null;
          if (projectVersion !== null) {
            const pending = { scope, version: projectVersion, result: outcome, pick: () => committed };
            pendingProjectChoice = pending;
            void outcome.then(() => { if (pendingProjectChoice === pending) pendingProjectChoice = null; });
          }
          agentCalls.set(callId, outcome);
        }
        const owner = agentBudget;
        void outcome.then((output) => { if (live && owner.generation === generation()) answer(callId, output); });
        return;
      }
      const prepared = prepareContext(name, args);
      if (prepared instanceof Promise) {
        void prepared.then((ctx) => { if (live) answer(callId, runVoiceTool(name, args, ctx)); });
      } else {
        answer(callId, runVoiceTool(name, args, prepared));
      }
    }).then(keep);
    return () => {
      live = false;
      agentBudget.calls.clear();
      stops.forEach((stop) => stop());
    };
  }, []);
}

function parseArguments(raw: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(raw);
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
