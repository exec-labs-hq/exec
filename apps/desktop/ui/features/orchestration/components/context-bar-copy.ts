import { rollupLiveness, treeLivenessLabel, type OrchestrationTreeContext } from '../model/tree.js';

export interface ContextBarSentences {
  display: string;
  full: string;
}

/** Produces compact and accessible status copy from the durable tree projection. */
export function contextBarSentences(context: OrchestrationTreeContext): ContextBarSentences {
  if (context.shape === 'leaf') {
    return { display: leafSummarySentence(context), full: leafFullSentence(context) };
  }
  return { display: orchestratorSummarySentence(context), full: orchestratorFullSentence(context) };
}

function leafSummarySentence(context: OrchestrationTreeContext): string {
  const worker = context.node.worker;
  const rawHeadline = context.node.headline || worker.lastActivity || worker.latestReport;
  const shortText = summarizeDescription(rawHeadline, 5);
  if (worker.liveness === 'needs_parent') {
    return shortText ? `needs you · ${shortText}` : 'needs you';
  }
  return shortText || treeLivenessLabel(worker.liveness);
}

function leafFullSentence(context: OrchestrationTreeContext): string {
  const worker = context.node.worker;
  const rawHeadline = context.node.headline || worker.lastActivity || worker.latestReport;
  if (worker.liveness === 'needs_parent') {
    return rawHeadline ? `needs you · ${rawHeadline}` : 'needs you';
  }
  return rawHeadline || treeLivenessLabel(worker.liveness);
}

function orchestratorSummarySentence(context: OrchestrationTreeContext): string {
  if (context.node.worker.liveness === 'stopping' || rollupLiveness(context.node) === 'stopping') {
    return 'Stopping coordinated work';
  }
  if (context.node.worker.liveness === 'waiting_for_children') {
    return 'Waiting for workers to finish';
  }
  if (context.node.headline) return summarizeDescription(context.node.headline, 5);
  const count = context.children.length;
  if (count === 0) return 'Ready to coordinate';
  if (count === 1) return `Coordinating ${summarizeDescription(context.children[0]?.worker.title, 4)}`;
  return `Coordinating ${count} delegated tasks`;
}

function orchestratorFullSentence(context: OrchestrationTreeContext): string {
  if (context.node.worker.liveness === 'stopping' || rollupLiveness(context.node) === 'stopping') {
    return 'Stopping coordinated work. Partial changes will remain available for review.';
  }
  if (context.node.worker.liveness === 'waiting_for_children') {
    return 'Waiting for active workers to finish before continuing.';
  }
  if (context.node.headline) return context.node.headline;
  const count = context.children.length;
  if (count === 0) return 'Ready to coordinate';
  const childSummaries = context.children.map(
    (child) => `${child.worker.title} ${treeLivenessLabel(child.worker.liveness)}`,
  );
  return `${count} ${count === 1 ? 'task' : 'tasks'} · ${childSummaries.join(' · ')}`;
}

function summarizeDescription(text: string | null | undefined, maxWords = 5): string {
  if (!text) return '';
  const trimmed = text.trim();
  if (!trimmed) return '';
  const firstSentence = trimmed.split(/(?<=[.!?])\s+/)[0]?.trim().replace(/[.!?]+$/, '') ?? trimmed;
  const words = firstSentence.split(/\s+/);
  return words.length <= maxWords ? firstSentence : words.slice(0, maxWords).join(' ');
}
