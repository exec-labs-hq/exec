import type { SemanticTokenTone } from '../../../components/SemanticToken.js';
import type { WorkerLiveness } from '../model/contracts.js';
import { rollupLiveness, type OrchestrationTreeContext } from '../model/tree.js';
import { resolveWorkerLivenessToken } from '../model/worker-token.js';

export interface ContextBarSummary {
  /** The plain text: `3 agents` for a lead, what it is doing for a worker. */
  text: string;
  /** The one state a person should notice, drawn as a token beside the text. */
  status: { label: string; tone: SemanticTokenTone };
}

/** Compact status copy for the context bar, from the durable tree projection. */
export function contextBarSummary(context: OrchestrationTreeContext): ContextBarSummary {
  if (context.shape === 'leaf') {
    const { worker } = context.node;
    const doing = context.node.headline || worker.lastActivity || worker.latestReport;
    return { text: firstWords(doing, 5) || worker.title, status: resolveWorkerLivenessToken(worker.liveness) };
  }
  const stopping = context.node.worker.liveness === 'stopping' || rollupLiveness(context.node) === 'stopping';
  const states = context.children.map((child) => child.worker.liveness);
  return {
    text: `${states.length} ${states.length === 1 ? 'agent' : 'agents'}`,
    status: stopping ? resolveWorkerLivenessToken('stopping') : agentsStatus(states),
  };
}

const ACTIVE = new Set<WorkerLiveness>(['starting', 'working', 'quiet', 'waiting_for_children']);

/**
 * The most urgent state among the agents a lead has, with how many are in it:
 * what needs the person, then what is working, then what went wrong. Only
 * direct children count, so a deep tree is never summed into a misleading total.
 */
function agentsStatus(states: readonly WorkerLiveness[]): ContextBarSummary['status'] {
  const count = (match: (state: WorkerLiveness) => boolean): number => states.filter(match).length;
  const asking = count((state) => state === 'needs_parent');
  if (asking > 0) return { label: `${asking} ${asking === 1 ? 'needs' : 'need'} you`, tone: 'warning' };
  const active = count((state) => ACTIVE.has(state));
  if (active > 0) return { label: `${active} working`, tone: 'active' };
  const failed = count((state) => state === 'failed');
  if (failed > 0) return { label: `${failed} failed`, tone: 'danger' };
  const stopped = count((state) => state === 'stopped');
  if (stopped > 0) return { label: `${stopped} stopped`, tone: 'neutral' };
  return states.every((state) => state === 'ready')
    ? resolveWorkerLivenessToken('ready')
    : resolveWorkerLivenessToken('queued');
}

function firstWords(text: string | null | undefined, maxWords: number): string {
  const trimmed = text?.trim();
  if (!trimmed) return '';
  const firstSentence = trimmed.split(/(?<=[.!?])\s+/)[0]?.trim().replace(/[.!?]+$/, '') ?? trimmed;
  const words = firstSentence.split(/\s+/);
  return words.length <= maxWords ? firstSentence : words.slice(0, maxWords).join(' ');
}
