import { useEffect, useMemo, useRef } from 'react';

import { on } from '../../../platform/tauri/events.js';
import { teachFinish, teachSetFollowUps, teachSubmitStep } from '../../../platform/tauri/teach.js';
import { voiceToolResult } from '../../../platform/tauri/voice.js';
import { formatHarnessName, useReadyHarnesses } from '../../agents/public.js';
import { launchableTerminalAgents, useTerminalAgentCatalog } from '../../terminal/public.js';
import type { ReadyAgent, VoiceDestination, AgentChoice, ProjectOption } from '../model/destination.js';
import { runVoiceTool, type VoiceToolContext } from '../model/voice-tools.js';
import type { TeachingPort } from './teaching-hold.js';
import { lessonKey, VoiceLessons, type LessonOutcome } from './voice-lessons.js';

export interface UseVoiceToolsOptions {
  destination: VoiceDestination;
  projects: readonly ProjectOption[];
  agentPick: AgentChoice | null;
  chooseDestination: (destination: VoiceDestination) => void;
  chooseAgent: (agent: AgentChoice | null, repositoryId: string) => void;
  teaching: TeachingPort;
  /** The conversation a lesson written by the voice belongs to, as it is when its first step arrives. */
  ownerConversationId?: string | null;
}

/** What the model hears after a lesson was handed to the board. It speaks for itself, so the model stays quiet. */
const PLAYING = 'The lesson is playing aloud and on the board by itself. Say nothing more about it.';
const MAX_REASONS = 3;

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
    },
  };
  const latest = useRef(context);
  latest.current = context;
  const teaching = useRef(options.teaching);
  teaching.current = options.teaching;
  const owner = useRef(options.ownerConversationId ?? null);
  owner.current = options.ownerConversationId ?? null;

  const lessons = useMemo(() => new VoiceLessons({
    begin: (key, ownerId) => teaching.current.begin(key, ownerId),
    submit: (key, step, title) => teachSubmitStep(key, step, title),
    finish: (key) => teachFinish(key),
    close: (key) => teaching.current.finish(key),
    abort: (key) => (teaching.current.abort ? teaching.current.abort(key) : teaching.current.finish(key)),
  }), []);

  useEffect(() => {
    let live = true;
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
            // A call that ended, or a lesson cut short, gets no answer and no follow-ups.
            if (!live || outcome.aborted) return;
            if (!outcome.ok) {
              answer(callId, {
                ok: false,
                error: 'The lesson could not be drawn.',
                reasons: outcome.refused.slice(0, MAX_REASONS),
              });
              return;
            }
            const followUps = parseArguments(raw).follow_ups;
            if (Array.isArray(followUps)) {
              const chips = followUps.filter((item): item is string => typeof item === 'string');
              void teachSetFollowUps(chips, lessonKey(callId)).catch(() => undefined);
            }
            answer(callId, { ok: true, steps: outcome.steps, note: PLAYING });
            void lessons.close(callId);
          });
        return;
      }
      answer(callId, runVoiceTool(name, parseArguments(raw), latest.current));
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
