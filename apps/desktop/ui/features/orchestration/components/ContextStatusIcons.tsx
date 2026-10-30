import { Check, CircleAlert, Clock3, LoaderCircle, MessageCircleQuestion, Square } from 'lucide-react';

import { SemanticToken } from '../../../components/SemanticToken.js';
import type { WorkerLiveness } from '../model/contracts.js';
import type { OrchestrationTreeContext } from '../model/tree.js';
import { resolveWorkerLivenessToken } from '../model/worker-token.js';

/** Compact: one notch under the list chips so the pill sits inside the 24px controls of the strip. */
const PILL = '!h-4.5 !min-h-0 !gap-1 !rounded-compact-control !px-1.5';

/** Only the glyph is local. Tone and wording come from the same token the agents list uses. */
const GLYPH = {
  working: LoaderCircle,
  needs_parent: MessageCircleQuestion,
  failed: CircleAlert,
  ready: Check,
  stopped: Square,
  queued: Clock3,
  stopping: Square,
  starting: LoaderCircle,
  quiet: Clock3,
  waiting_for_children: Clock3,
} as const satisfies Record<WorkerLiveness, unknown>;
type StatusKind = keyof typeof GLYPH;
const ORDER: StatusKind[] = ['needs_parent', 'failed', 'working', 'starting', 'quiet', 'waiting_for_children', 'stopping', 'queued', 'ready', 'stopped'];

function statusKind(liveness: WorkerLiveness, leaf: boolean): StatusKind {
  return !leaf && (liveness === 'starting' || liveness === 'quiet' || liveness === 'waiting_for_children') ? 'working' : liveness;
}

export function contextStatusLabel(context: OrchestrationTreeContext): string {
  return statusCounts(context)
    .map(([kind, count]) => `${count} ${resolveWorkerLivenessToken(kind).label.toLowerCase()}`)
    .join(', ');
}

/**
 * One fused pill. For a worker it names that worker's state. For a lead, the state that most needs
 * attention sets the icon and tint, and a mix of states reads as "that count of the total". The
 * full breakdown is on hover and for assistive tech.
 */
export function ContextStatusIcons({ context }: { context: OrchestrationTreeContext }): React.JSX.Element | null {
  const counts = statusCounts(context);
  const primary = counts[0];
  if (!primary) return null;
  const [kind, count] = primary;
  const total = counts.reduce((sum, [, n]) => sum + n, 0);
  const { label: word, tone } = resolveWorkerLivenessToken(kind);
  const Glyph = GLYPH[kind];
  const leaf = context.shape === 'leaf';
  const description = leaf ? word : contextStatusLabel(context);
  const label = leaf ? word : counts.length > 1 ? `${count}/${total}` : String(count);
  return <span role="img" aria-label={description} title={description} className="inline-flex shrink-0">
    <SemanticToken tone={tone} label={label} className={PILL} icon={<Glyph aria-hidden="true" className="size-3" strokeWidth={1.6} />} />
  </span>;
}

function statusCounts(context: OrchestrationTreeContext): [StatusKind, number][] {
  const workers = context.shape === 'leaf' ? [context.node.worker] : context.children.map((node) => node.worker);
  const counts = new Map<StatusKind, number>();
  for (const worker of workers) {
    const kind = statusKind(worker.liveness, context.shape === 'leaf');
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  return ORDER.filter((kind) => counts.has(kind)).map((kind) => [kind, counts.get(kind)!]);
}
