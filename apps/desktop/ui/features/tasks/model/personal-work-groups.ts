import type { OrchestrationMessage, RunView, WorkerView } from '../../orchestration/public.js';
import { composerTitle, personalFailureCause } from './personal-failure-copy.js';
import { canonicalId, missingResults, workerResults } from './personal-results.js';
import type { PersonalQuestion, PersonalWork, PersonalWorkRow } from './personal-types.js';
import { personalWorkCopy, personalWorkTone } from './personal-work-copy.js';

const MAX_DEPTH = 4;
const ENDED = new Set(['ready', 'stopped', 'failed']);

export type QuestionsByWorker = ReadonlyMap<string, readonly OrchestrationMessage[]>;

/** Owned, corroborated view of a Run: canonical ids, the root, and direct-parent edges. */
export interface OwnedRun {
  rootId: string;
  byId: Map<string, WorkerView>;
  childrenOf: Map<string, WorkerView[]>;
}

export function ownRun(run: RunView | null | undefined, conversationId: string | undefined): OwnedRun | null {
  if (!run || !conversationId || run.parentConversationId !== conversationId) return null;
  const root = run.workers.find((w) => w.parentWorkerId === null);
  if (!root) return null;
  const byId = new Map<string, WorkerView>();
  for (const w of run.workers) {
    if (w.parentWorkerId === null) continue;
    const id = canonicalId(w.id);
    const known = byId.get(id);
    // The started worker supersedes its `queued_` presentation row.
    if (!known || (known.id !== id && w.id === id)) byId.set(id, w);
  }
  const childrenOf = new Map<string, WorkerView[]>();
  for (const w of byId.values()) {
    const parent = canonicalId(w.parentWorkerId!);
    childrenOf.set(parent, [...(childrenOf.get(parent) ?? []), w]);
  }
  return { rootId: canonicalId(root.id), byId, childrenOf };
}

function row(worker: WorkerView, depth: number, questions: QuestionsByWorker, taken: Set<string>): PersonalWorkRow {
  const asked = questions.get(worker.id) ?? questions.get(canonicalId(worker.id)) ?? [];
  const needsAnswer = (worker.openQuestions ?? 0) > 0 || worker.liveness === 'needs_parent' || asked.length > 0;
  const ended = ENDED.has(worker.liveness) || worker.liveness === 'stopping';
  const label = personalWorkCopy(worker);
  const active = !['stopped', 'failed', 'stopping'].includes(worker.liveness);
  return { workerId: canonicalId(worker.id), presentationId: worker.id, depth, title: worker.title, harnessId: worker.harnessId,
    label, tone: personalWorkTone(worker), cause: personalFailureCause(worker),
    canStop: active && (worker.liveness !== 'ready' || (worker.openQuestions ?? 0) > 0),
    canRetry: worker.liveness === 'stopped' || worker.liveness === 'failed',
    canSteer: !ended && ['working', 'starting', 'quiet', 'waiting_for_children'].includes(worker.liveness),
    needsAnswer, generation: worker.generation,
    questions: asked.map((message): PersonalQuestion => ({ kind: 'question', id: message.messageId,
      workerId: canonicalId(worker.id), text: message.text, message })),
    results: workerResults(worker, taken), missing: missingResults(worker) };
}

/** One group: top-level workers in claim order, each followed by its descendants in native order. */
export function buildGroup(id: string, pending: boolean, owned: OwnedRun, top: WorkerView[],
  questions: QuestionsByWorker, shown: Set<string>, taken: Set<string>): PersonalWork | null {
  const rows: PersonalWorkRow[] = [];
  const visit = (worker: WorkerView, depth: number): void => {
    const canonical = canonicalId(worker.id);
    if (shown.has(canonical)) return;
    shown.add(canonical);
    rows.push(row(worker, Math.min(depth, MAX_DEPTH), questions, taken));
    for (const child of owned.childrenOf.get(canonical) ?? []) visit(child, depth + 1);
  };
  for (const worker of top) visit(worker, 0);
  return rows.length === 0 ? null : { kind: 'work', id, pending, rows };
}

export const retryText = (title: string): string => `Try again: ${composerTitle(title)}`;
export const steerText = (title: string): string => `About ${composerTitle(title)}: `;
