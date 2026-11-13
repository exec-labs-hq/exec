import { useEffect, useMemo, useRef } from 'react';

import { on } from '../../../platform/tauri/events.js';
import { teachFinish, teachSubmitStep } from '../../../platform/tauri/teach.js';
import { voiceToolResult } from '../../../platform/tauri/voice.js';
import { formatHarnessName, useReadyHarnesses } from '../../agents/public.js';
import { launchableTerminalAgents, useTerminalAgentCatalog } from '../../terminal/public.js';
import { createLoopFromVoice } from '../../loops/public.js';
import { setModelEffort } from '../../conversations/model-effort-public.js';
import type { HarnessModel } from '../../../../../../packages/core/src/harness-host/protocol.js';
import type { ReadyAgent, VoiceDestination, AgentChoice, ProjectOption } from '../model/destination.js';
import { runVoiceTool, type VoiceToolContext } from '../model/voice-tools.js';
import { resolveVoiceLoopCall } from '../model/voice-loop-target.js';
import { resolveOpen } from '../model/voice-open.js';
import type { TeachingPort } from './teaching-hold.js';
import { catalogTarget, ensureCatalog, knownModels, toVoiceModel } from './voice-catalogs.js';
import { readEffectiveAgent } from './voice-effective-agent.js';
import { VoiceLessons, type LessonOutcome } from './voice-lessons.js';

export interface UseVoiceToolsOptions {
  destination: VoiceDestination;
  projects: readonly ProjectOption[];
  agentPick: AgentChoice | null;
  chooseDestination: (destination: VoiceDestination) => void;
  chooseAgent: (agent: AgentChoice | null, repositoryId: string) => void;
  /** Choose the agent and model when no project is the destination (Tasks), as the pill does. */
  pickAgent: (agent: AgentChoice) => void;
  /** Read one agent's model catalog, as the Composer does. */
  loadModels: (harnessId: string) => Promise<readonly HarnessModel[]>;
  teaching: TeachingPort;
  /** The conversation a lesson written by the voice belongs to, as it is when its first step arrives. */
  ownerConversationId?: string | null;
  /** Bring the Console forward on a route. */
  showRoute: (route: string) => Promise<void>;
  /** Show the task the latest spoken request went to. False when there is none yet. */
  showLatestTask: () => boolean;
  /** Stop the newest spoken request on this call that is still running. */
  stopRequest: () => Promise<Record<string, unknown>>;
}

/** What the model hears after a lesson was handed to the board. It speaks for itself, so the model stays quiet. */
const PLAYING = 'The lesson is playing aloud and on the board by itself. Say nothing more about it.';
const MAX_REASONS = 3;
const LOOP_FAILED = "Couldn't create the Loop right now. Try again.";
const NO_TASK_YET = 'Nothing has been asked for on this call yet, so there is no task to show.';
const COULDNT_OPEN = "Couldn't open that right now. Try again.";

/**
 * Answers the functions the voice model calls: switching project, choosing an agent, listing what
 * exists, and teaching. They act on the same state the call pill shows, so a spoken change and a
 * clicked one can never disagree, and each is answered exactly once.
 */
export function useVoiceTools(options: UseVoiceToolsOptions): void {
  const { items } = useReadyHarnesses();
  const { items: terminals } = useTerminalAgentCatalog();
  const ready = useMemo<ReadyAgent[]>(() => [...items.map((item) => ({
    harnessId: item.harnessId,
    name: item.displayName || formatHarnessName(item.harnessId),
    models: item.models.map((model) => model.id),
  })), ...launchableTerminalAgents(terminals).map((agent) => ({
    kind: 'terminal' as const, harnessId: agent.id, name: `${agent.displayName} (Terminal)`, models: [],
  }))], [items, terminals]);

  // Always read the newest state: a call lasts far longer than one render. The context is the
  // working copy the tools update, rebuilt on every render, which by then includes what they did.
  const context: VoiceToolContext = {
    destination: options.destination,
    projects: options.projects,
    ready,
    agentPick: options.agentPick,
    chooseDestination: options.chooseDestination,
    chooseAgent: (agent) => {
      if (context.destination.kind === 'project') options.chooseAgent(agent, context.destination.repositoryId);
      else if (agent) options.pickAgent(agent);
    },
    setEffort: setModelEffort,
  };
  const latest = useRef(context);
  latest.current = context;
  const inventory = useRef(items);
  inventory.current = items;
  const loadModels = useRef(options.loadModels);
  loadModels.current = options.loadModels;
  /** What the pill shows and the catalogs now known, read when a call arrives and not when it last rendered. */
  const refresh = (target: VoiceToolContext): VoiceToolContext => {
    const shown = readEffectiveAgent();
    target.effective = shown.agent;
    target.agentFixed = shown.fixed;
    target.ready = target.ready.map((agent) => {
      const models = knownModels(inventory.current.find((item) => item.harnessId === agent.harnessId));
      return models.length === 0 ? agent : { ...agent, models: models.map((model) => model.id), catalog: models.map(toVoiceModel) };
    });
    return target;
  };
  const teaching = useRef(options.teaching);
  teaching.current = options.teaching;
  const owner = useRef(options.ownerConversationId ?? null);
  owner.current = options.ownerConversationId ?? null;
  const actions = useRef(options);
  actions.current = options;

  const lessons = useMemo(() => new VoiceLessons({
    begin: (key, ownerId) => teaching.current.begin(key, ownerId),
    submit: (key, step, title) => teachSubmitStep(key, step, title),
    finish: (key) => teachFinish(key),
    close: (key) => teaching.current.finish(key),
    abort: (key) => (teaching.current.abort ? teaching.current.abort(key) : teaching.current.finish(key)),
  }), []);

  useEffect(() => {
    let live = true;
    // A repeated delivery of one call reuses the first outcome instead of creating a second Loop.
    const loopCalls = new Map<string, Promise<Record<string, unknown>>>();
    const stops: Array<() => void> = [];
    const keep = (stop: () => void): void => {
      if (live) stops.push(stop);
      else stop();
    };
    const answer = (callId: string, output: unknown): void => {
      void voiceToolResult(callId, output).catch(() => undefined);
    };

    void on('voice:lesson_step', ({ callId, title, step }) => lessons.step(callId, title, step, owner.current)).then(keep);
    void on('voice:lesson_aborted', ({ callId }) => { void lessons.abort(callId); }).then(keep);
    void on('voice:tool_call', ({ callId, name, arguments: raw }) => {
      if (name === 'explain') {
        void lessons.finish(callId)
          .catch((): LessonOutcome => ({ ok: false, steps: 0, refused: [] }))
          .then((outcome) => {
            // A call that ended, or a lesson cut short, gets no answer.
            if (!live || outcome.aborted) return;
            if (!outcome.ok) {
              answer(callId, {
                ok: false,
                error: 'The lesson could not be drawn.',
                reasons: outcome.refused.slice(0, MAX_REASONS),
              });
              return;
            }
            answer(callId, { ok: true, steps: outcome.steps, note: PLAYING });
            void lessons.close(callId);
          });
        return;
      }
      if (name === 'create_loop') {
        let outcome = loopCalls.get(callId);
        if (!outcome) {
          const parsed = resolveVoiceLoopCall(parseArguments(raw), latest.current);
          if (!parsed.ok) {
            answer(callId, parsed.output);
            return;
          }
          const { target, ...rest } = parsed.value;
          outcome = createLoopFromVoice({
            repositoryId: target.project.repositoryId,
            projectName: target.project.repositoryName,
            harnessId: target.agent.harnessId,
            agentName: target.agent.name,
            modelId: target.modelId,
            requestId: `voice-loop-start:${callId}`,
            ...rest,
          });
          loopCalls.set(callId, outcome);
        }
        void outcome
          .catch((): Record<string, unknown> => ({ ok: false, error: LOOP_FAILED }))
          .then((result) => {
            if (live) answer(callId, result);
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
      if (name === 'stop_task') {
        void actions.current.stopRequest().then((output) => { if (live) answer(callId, output); });
        return;
      }
      const args = parseArguments(raw);
      const respond = (): void => answer(callId, runVoiceTool(name, args, refresh(latest.current)));
      const harnessId = catalogTarget(name, args, refresh(latest.current));
      const item = inventory.current.find((entry) => entry.harnessId === harnessId);
      if (!item || knownModels(item).length > 0) {
        respond();
        return;
      }
      // The agent's models are read from it on demand, so a first spoken model or effort waits for them.
      void ensureCatalog(item, loadModels.current).then(() => {
        if (live) respond();
      });
    }).then(keep);
    return () => {
      live = false;
      stops.forEach((stop) => stop());
      void lessons.cancelAll();
    };
  }, [lessons]);
}

function parseArguments(raw: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(raw);
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
