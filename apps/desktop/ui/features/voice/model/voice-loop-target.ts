import type { ProjectOption, ReadyAgent } from './destination.js';
import { selectChatAgent } from './voice-loop-agent.js';
import { selectProject } from './voice-loop-project.js';
import type { VoiceToolContext, VoiceToolOutput } from './voice-tools.js';

export interface ResolvedVoiceLoopTarget {
  project: ProjectOption;
  agent: ReadyAgent;
  modelId: string | null;
}

const str = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

export interface ParsedVoiceLoopCall {
  target: ResolvedVoiceLoopTarget;
  goal: string;
  name?: string;
  scheduled?: boolean;
  times?: string[];
  weekdays?: string[];
  timezone?: string;
  timeLimitMinutes?: number;
  runNow?: boolean;
}

export function resolveVoiceLoopCall(
  args: Record<string, unknown>,
  context: VoiceToolContext,
): { ok: true; value: ParsedVoiceLoopCall } | { ok: false; output: VoiceToolOutput } {
  const projectOutcome = selectProject(str(args.project), context);
  if (!projectOutcome.ok) return projectOutcome;

  const agentOutcome = selectChatAgent(str(args.agent), str(args.model), context);
  if (!agentOutcome.ok) return agentOutcome;

  const scheduled = typeof args.scheduled === 'boolean' ? args.scheduled : undefined;
  const timeLimitMinutes = typeof args.time_limit_minutes === 'number' && Number.isFinite(args.time_limit_minutes)
    ? args.time_limit_minutes
    : undefined;
  const name = str(args.name) || undefined;
  const timezone = str(args.timezone) || undefined;
  const times = Array.isArray(args.times) ? args.times.filter((item): item is string => typeof item === 'string') : undefined;
  const weekdays = Array.isArray(args.weekdays) ? args.weekdays.filter((item): item is string => typeof item === 'string') : undefined;
  return {
    ok: true,
    value: {
      target: {
        project: projectOutcome.project,
        agent: agentOutcome.agent,
        modelId: agentOutcome.modelId,
      },
      goal: str(args.goal),
      ...(name ? { name } : {}),
      ...(scheduled !== undefined ? { scheduled } : {}),
      ...(times ? { times } : {}),
      ...(weekdays ? { weekdays } : {}),
      ...(timezone ? { timezone } : {}),
      ...(timeLimitMinutes !== undefined ? { timeLimitMinutes } : {}),
      ...(args.run_now === true ? { runNow: true } : {}),
    },
  };
}
