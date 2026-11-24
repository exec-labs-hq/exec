import type { AgentChoice, ProjectOption, ReadyAgent, VoiceDestination } from './destination.js';

/**
 * A working copy of the call's state. Tools in one run act in order but React has not rendered
 * between them, so each tool records what it changed here, and the next one starts from that.
 */
export interface VoiceToolContext {
  destination: VoiceDestination;
  projects: readonly ProjectOption[];
  ready: readonly ReadyAgent[];
  /** The agent picked on this call for the current project, if any. */
  agentPick: AgentChoice | null;
  /** The agent and model the pill shows as doing the work, whoever chose them. Null before one resolves. */
  effective?: AgentChoice | null;
  /** True while an open Task owns its agent and model, so only its effort can change. */
  agentFixed?: boolean;
  chooseDestination(destination: VoiceDestination): void;
  chooseAgent(agent: AgentChoice | null): void;
  /** Set one model's effort everywhere a message to that model is sent. */
  setEffort?(modelId: string, effort: string): void;
}

export type VoiceToolOutput = Record<string, unknown>;

export function placeName(destination: VoiceDestination): string {
  return destination.kind === 'tasks' ? destination.conversationId ? 'Selected bot' : 'No bot chosen' : destination.repositoryName;
}
