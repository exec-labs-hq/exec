import type { SkillInstallation } from '../../../orchestration/public.js';

export const BUILTIN_SKILLS = [
  { name: 'exec-swarm-orchestrator', label: 'Swarm Orchestrator', description: 'Coordinate 1 agent or a multi-agent swarm in shared or isolated worktrees over MCP.' },
  { name: 'exec-planner-guide', label: 'Planner guide', description: 'Write a detailed plan folder an agent can follow without drifting.' },
  { name: 'exec-reviewer-guide', label: 'Reviewer guide', description: 'How an agent reviews a worktree and records its findings.' },
  { name: 'exec-loops-guide', label: 'Loops guide', description: 'How an agent works one Run of a Loop and reports the result.' },
  { name: 'exec-memory-guide', label: 'Memory guide', description: 'Retrieve and remember checked notes in this checkout and personal memory.' },
  { name: 'exec-artifacts-guide', label: 'Artifacts guide', description: 'Explain or visualize something with an Exec Artifact and check it before handing it over.' },
  { name: 'exec-canvas-guide', label: 'Canvas guide', description: 'Design and edit an Exec Canvas with the canvas tools, and discover the rest of them.' },
  { name: 'exec-video-guide', label: 'Video guide', description: 'Make videos on an Exec Canvas: cut clips and images, generate music and voice, write motion graphics, cut a timeline, check it and export.' },
  { name: 'exec-computer-use', label: 'Computer Use', description: 'Operate macOS desktop GUI applications with edge-to-edge mirror view.' },
] as const;

export type SkillViewerTarget =
  | { kind: 'builtin'; label: string; name: string }
  | { kind: 'user'; label: string; body: string }
  | { kind: 'discovered'; label: string; name: string; body?: string };

export function skillSourcesLabel(sources: readonly string[]): string {
  const hasAgents = sources.includes('agents');
  const hasClaude = sources.includes('claude');
  if (hasAgents && hasClaude) return 'Agents & Claude';
  if (hasClaude) return 'Claude';
  if (hasAgents) return 'Agents';
  return 'Available';
}

export function groupSkillStatus(status: SkillInstallation[]): Map<string, SkillInstallation[]> {
  const grouped = new Map<string, SkillInstallation[]>();
  for (const entry of status) {
    const list = grouped.get(entry.skillName) ?? [];
    list.push(entry);
    grouped.set(entry.skillName, list);
  }
  return grouped;
}

export function skillDestinationLabel(destination: string): string {
  switch (destination) {
    case 'claude': return 'Claude';
    case 'agents': return 'compatible agents';
    default: return destination;
  }
}

export function skillFirstLine(body: string): string {
  const line = body.split('\n').find((candidate) => candidate.trim().length > 0)?.trim() ?? '';
  return line.length > 96 ? `${line.slice(0, 95)}…` : line || 'Empty skill';
}

export function skillErrorMessage(error: unknown, fallback: string): string {
  if (error && typeof error === 'object' && 'message' in error) {
    const message = String((error as { message: unknown }).message);
    if (message) return message;
  }
  return fallback;
}
