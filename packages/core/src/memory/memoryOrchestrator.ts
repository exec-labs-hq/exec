/**
 * MemoryOrchestrator — shared memory policy for Live Host and workers.
 *
 * `execm` already provides storage/search. This layer defines what orchestration
 * is allowed to write and retrieve: bounded trace summaries, explicit facts,
 * permission decisions, and worker results. It never persists raw prompts,
 * hidden reasoning, secrets, or full tool output. Data flow: live/worker events
 * -> MemoryWriteQueue -> MemoryClient/execm; worker queries -> bounded hits.
 */

import { extractEntities } from './entities.js';
import type { MemoryClient } from './MemoryClient.js';
import { MemoryWriteQueue } from './MemoryWriteQueue.js';
import type {
  MemoryKind,
  MemoryScope,
  MemorySearchHit,
  MemoryWriteJob,
} from './types.js';
import { clampText, MEMORY_HIT_MAX_TEXT, MEMORY_SEARCH_MAX_HITS } from './types.js';

export interface MemoryOrchestratorOptions {
  client: MemoryClient;
  scope: MemoryScope;
  queue?: MemoryWriteQueue;
  now?: () => number;
}

export interface TurnTraceInput {
  userText: string;
  hostText?: string;
  outcome: string;
  taskIds?: readonly string[];
  epoch?: number;
}

export interface TaskTraceInput {
  taskId: string;
  title: string;
  state: string;
  summary: string;
  detail?: string;
}

export interface PermissionTraceInput {
  taskId?: string;
  action: string;
  command: string;
  approved: boolean;
}

export interface WorkerResultInput {
  taskId: string;
  role?: string;
  model?: string;
  summary: string;
  detail?: string;
}

export interface RememberFactInput {
  text: string;
  tags?: readonly string[];
  importance?: number;
}

export interface WorkerMemoryContextInput {
  query: string;
  workspaceId?: string;
  sessionId?: string;
  limit?: number;
}

/** Shared orchestration memory writer/retriever. */
export class MemoryOrchestrator {
  private readonly queue: MemoryWriteQueue;
  private readonly now: () => number;
  private nextId = 1;

  constructor(private readonly opts: MemoryOrchestratorOptions) {
    this.queue = opts.queue ?? new MemoryWriteQueue(opts.client);
    this.now = opts.now ?? (() => Date.now());
  }

  /** Queue a compact record for one completed live turn. */
  recordTurnTrace(input: TurnTraceInput): void {
    const lines = [
      `User: ${input.userText}`,
      input.hostText ? `Exec: ${input.hostText}` : '',
      `Outcome: ${input.outcome}`,
      input.taskIds?.length ? `Tasks: ${input.taskIds.join(', ')}` : '',
    ].filter(Boolean);
    this.enqueue('trace', lines.join('\n'), {
      priority: 'low',
      source: 'agent',
      tags: ['turn', 'live_host'],
      refs: input.taskIds ?? [],
      epoch: input.epoch,
      importance: 0.25,
    });
  }

  /** Queue a compact task lifecycle record. */
  recordTaskTrace(input: TaskTraceInput): void {
    this.enqueue('trace', `${input.title}: ${input.state} — ${input.summary}\n${input.detail ?? ''}`, {
      priority: input.state === 'blocked' || input.state === 'failed' ? 'normal' : 'low',
      source: 'agent',
      tags: ['task', input.state],
      refs: [input.taskId],
      importance: input.state === 'completed' ? 0.45 : 0.3,
    });
  }

  /** Queue a bounded permission decision record. */
  recordPermissionDecision(input: PermissionTraceInput): void {
    this.enqueue(
      'episode',
      `${input.approved ? 'Approved' : 'Denied'} ${input.action}: ${input.command}`,
      {
        priority: 'normal',
        source: 'agent',
        tags: ['permission', input.approved ? 'approved' : 'denied'],
        refs: input.taskId ? [input.taskId] : [],
        importance: 0.55,
      },
    );
  }

  /** Queue a worker result summary. */
  recordWorkerResult(input: WorkerResultInput): void {
    this.enqueue(
      'episode',
      `${input.role ?? 'worker'} ${input.model ?? ''} result for ${input.taskId}: ${input.summary}\n${input.detail ?? ''}`,
      {
        priority: 'normal',
        source: 'agent',
        tags: ['worker_result', input.role ?? 'worker'],
        refs: [input.taskId],
        importance: 0.6,
      },
    );
  }

  /** Explicit user-authored durable fact. */
  rememberFact(input: RememberFactInput): void {
    this.enqueue('fact', input.text, {
      priority: 'high',
      source: 'user',
      tags: ['explicit', ...(input.tags ?? [])],
      refs: [],
      importance: input.importance ?? 0.9,
    });
  }

  /** Retrieve bounded memory for a worker prompt/tool, never raw history. */
  async searchForWorker(input: WorkerMemoryContextInput): Promise<MemorySearchHit[]> {
    const query = sanitize(input.query, 300);
    if (!query) return [];
    return this.opts.client
      .search({
        query,
        limit: Math.min(input.limit ?? MEMORY_SEARCH_MAX_HITS, MEMORY_SEARCH_MAX_HITS),
        filters: {
          workspaceId: input.workspaceId ?? this.opts.scope.workspaceId,
          sessionId: input.sessionId ?? this.opts.scope.sessionId,
        },
      })
      .then((hits) => hits.map((hit) => ({ ...hit, text: clampText(hit.text, MEMORY_HIT_MAX_TEXT) })))
      .catch(() => []);
  }

  /** Format worker memory context as a small prompt block. */
  async buildWorkerMemoryContext(input: WorkerMemoryContextInput): Promise<string> {
    const hits = await this.searchForWorker(input);
    if (hits.length === 0) return '';
    return [
      '<memory_context>',
      ...hits.map((hit) => `- [${hit.kind}] ${hit.summary ?? hit.text}`),
      '</memory_context>',
    ].join('\n');
  }

  private enqueue(
    kind: MemoryKind,
    text: string,
    opts: {
      priority: MemoryWriteJob['priority'];
      source: 'agent' | 'user';
      tags: readonly string[];
      refs: readonly string[];
      importance: number;
      epoch?: number;
    },
  ): void {
    const cleaned = sanitize(text, 1_200);
    if (!cleaned) return;
    this.queue.enqueue({
      id: `orchestration-${this.now()}-${this.nextId++}`,
      priority: opts.priority,
      epoch: opts.epoch,
      node: {
        kind,
        text: cleaned,
        summary: clampText(cleaned, 220),
        source: { kind: opts.source },
        scope: this.opts.scope,
        entities: extractEntities(cleaned),
        tags: [...opts.tags],
        importance: opts.importance,
        refs: [...opts.refs],
        provenance: { policy: 'memory_orchestrator_v1' },
      },
    });
  }
}

function sanitize(text: string, max: number): string {
  return clampText(
    text
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/\b[A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD)[A-Z0-9_]*\s*=\s*\S+/gi, '[redacted]')
      .replace(/\s+/g, ' ')
      .trim(),
    max,
  );
}
