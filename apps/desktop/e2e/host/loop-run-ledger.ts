import { randomUUID } from 'node:crypto';
import type { LoopResumeReceipt, LoopRunSnapshot } from '../../ui/features/loops/model/run-page.js';
import type { PlaywrightTauriHost } from './tauri-host.js';
import { historyRow, runRecord, type LoopDefinition, type OwnedLoopRun } from './loop-run-records.js';

const CAPACITY = 128;
const problem = (code: string, message: string, retryable = false) => Object.assign(new Error(message), { code, retryable });
const invalid = () => problem('invalid_request', 'That Run request is not valid.');
const skipped = (reasonCode: string): LoopResumeReceipt => ({ runId: null, admitted: false, reasonCode });
const existing = (runId: string): LoopResumeReceipt => ({ runId, admitted: false, reasonCode: 'already_running' });

/** Run results are independent records. Receipt retries never create or rewrite another pursuit. */
export class LoopRunLedger {
  private readonly runs = new Map<string, OwnedLoopRun>();
  private readonly receipts = new Map<string, string>();

  constructor(private readonly host: PlaywrightTauriHost) {
    const definition = host.state.loops.definitions.find((item) => item.loopId === host.state.loops.runDetail.loop.id);
    if (definition) {
      const page = structuredClone(host.state.loops.runDetail) as LoopRunSnapshot;
      // The example calls this result needs_human; native admission resumes only a settled pause.
      if (page.pause && page.resume.allowed && page.run.phase === 'needs_human') {
        page.run.phase = 'settled';
        page.run.endedAtMs ??= host.state.nowMs;
      }
      this.runs.set(page.run.id, runRecord(host.state, definition, page, 'schedule'));
    }
  }

  private definition(loopId: string): LoopDefinition {
    const value = this.host.state.loops.definitions.find((item) => item.loopId === loopId);
    if (!value || !this.host.state.workspace.repositories.some((repo) => repo.id === value.repositoryId)) {
      throw problem('loop_unavailable', 'That Loop is unavailable.');
    }
    return value;
  }

  private owned(loopId: string, runId: string): OwnedLoopRun {
    const value = this.runs.get(runId);
    this.definition(loopId);
    if (!value || value.page.loop.id !== loopId || value.history.userId !== this.host.state.fapi.userId) {
      throw problem('loop_unavailable', 'That Loop is unavailable.');
    }
    return value;
  }

  get(loopId: string, runId: string): LoopRunSnapshot {
    const value = structuredClone(this.owned(loopId, runId).page);
    const definition = this.definition(loopId);
    value.loop = { id: loopId, name: definition.name, goal: definition.goal,
      schedulePaused: definition.state === 'paused' || definition.pause !== null,
      pauseSource: definition.pause?.source ?? null, pauseReason: definition.pause?.reason ?? null };
    const live = [...this.runs.values()].some((record) => record.page.loop.id === loopId && record.page.run.phase !== 'settled');
    const unavailable = value.workspace && !this.host.state.workspace.threads.some((thread) => thread.id === value.workspace!.threadId && thread.state === 'active');
    const reason = live ? 'loop_working' : value.run.resumedBy || !value.pause || value.run.phase !== 'settled' ? 'not_paused' : unavailable ? 'workspace_removed' : !definition.harnessId ? 'agent_not_chosen' : null;
    value.resume = { allowed: reason === null, refusal: reason, messageRequired: reason === null && Boolean(value.pause?.awaitingInput) };
    return value;
  }

  list(loopId: string) {
    this.definition(loopId);
    return { items: [...this.runs.values()].filter((record) => record.page.loop.id === loopId && record.history.userId === this.host.state.fapi.userId)
      .sort((a, b) => b.page.run.number - a.page.run.number).map(historyRow), nextCursor: null };
  }

  start(args: Record<string, unknown>): LoopResumeReceipt {
    if (Object.keys(args).some((key) => !['loop_id', 'request_id', 'resume_pursuit_id', 'message'].includes(key))
      || typeof args.loop_id !== 'string' || typeof args.request_id !== 'string'
      || Buffer.byteLength(args.request_id) < 1 || Buffer.byteLength(args.request_id) > 128
      || (args.resume_pursuit_id != null && typeof args.resume_pursuit_id !== 'string')
      || (args.message != null && (typeof args.message !== 'string' || Buffer.byteLength(args.message) > 4096))
      || (args.message != null && args.resume_pursuit_id == null)) throw invalid();
    const resumeId = args.resume_pursuit_id as string | null | undefined;
    const key = `${resumeId == null ? 'manual' : 'resume'}:${this.host.state.fapi.userId}:${args.request_id}`;
    const prior = this.receipts.get(key);
    if (prior) return existing(prior);
    const definition = this.definition(args.loop_id);
    const live = [...this.runs.values()].find((record) => record.page.loop.id === args.loop_id && record.page.run.phase !== 'settled');
    if (live) return existing(live.page.run.id);
    const source = resumeId == null ? undefined : [...this.runs.values()].find((record) => record.page.loop.id === args.loop_id && record.page.run.pursuitId === resumeId && record.page.pause && record.page.run.phase === 'settled' && !record.page.run.resumedBy);
    if (resumeId != null && !source) return skipped('not_paused');
    if (source?.page.workspace && !this.host.state.workspace.threads.some((thread) => thread.id === source.page.workspace!.threadId && thread.state === 'active')) return skipped('workspace_removed');
    if (!definition.harnessId) return skipped('agent_not_chosen');
    if (source?.page.pause?.awaitingInput && (typeof args.message !== 'string' || !args.message.trim())) throw invalid();
    if (this.runs.size >= CAPACITY || this.receipts.size >= CAPACITY) throw problem('loops_unavailable', 'The test host has reached its Run limit.', true);

    const runId = `run_${randomUUID()}`;
    const number = Math.max(0, ...[...this.runs.values()].filter((record) => record.page.loop.id === args.loop_id).map((record) => record.page.run.number)) + 1;
    const page: LoopRunSnapshot = {
      loop: { id: definition.loopId, name: definition.name, goal: definition.goal, schedulePaused: false, pauseSource: null, pauseReason: null },
      run: { id: runId, number, pursuitId: runId, phase: 'queued', outcome: null, startedAtMs: null, endedAtMs: null, resumedBy: null },
      workspace: source?.page.workspace ? { ...source.page.workspace, conversationId: null } : null,
      pause: null, report: null, events: [{ atMs: this.host.state.nowMs, kind: 'queued', code: null, text: `Run #${number} queued.` }],
      resume: { allowed: false, refusal: 'loop_working', messageRequired: false },
    };
    const brief = [definition.goal, source?.page.pause?.issue, args.message ? `The person says: ${args.message}` : null].filter(Boolean).join('\n\n');
    const record = runRecord(this.host.state, definition, page, 'manual', brief);
    this.runs.set(runId, record);
    this.receipts.set(key, runId);
    if (source) {
      source.page.run.resumedBy = runId;
      if (definition.pause?.source === 'system' && definition.pause.pursuitId === resumeId) {
        definition.pause = null as never;
        definition.state = 'enabled';
        definition.version++;
      }
    }
    definition.latestRunId = runId;
    definition.latestRunPhase = 'queued';
    definition.latestRunNeedsHuman = false;
    definition.latestRunVerdict = null as never;
    const frozen = structuredClone(definition);
    this.host.scheduleTask(20, () => this.bind(record, frozen));
    return { runId, admitted: true, reasonCode: null };
  }

  private async bind(record: OwnedLoopRun, definition: LoopDefinition): Promise<void> {
    const page = record.page;
    let thread = page.workspace ? this.host.state.workspace.threads.find((item) => item.id === page.workspace!.threadId) : undefined;
    if (!thread) {
      const repository = this.host.state.workspace.repositories.find((item) => item.id === definition.repositoryId)!;
      const threadId = `wt-${page.run.id}`;
      thread = { id: threadId, repositoryId: repository.id, title: `${definition.name} - Run ${page.run.number}`,
        branch: threadId, worktreePath: `/workspace/.exec-threads/${repository.id}/${threadId}`, state: 'active',
        archiveCommit: null, archivedAt: null, lastActive: this.host.state.nowMs, pinned: false,
        createdAt: this.host.state.nowMs, updatedAt: this.host.state.nowMs };
      this.host.state.workspace.threads.push(thread);
    }
    const ready = await this.host.invoke('console', 'harness_session_create', {
      thread_id: thread.id, harness_id: definition.harnessId, model_id: definition.modelId,
    }) as { binding: { sessionId: string } };
    const conversationId = ready.binding.sessionId;
    await this.host.invoke('console', 'harness_conversation_rename', { conversation_id: conversationId, title: `${definition.name} - Run ${page.run.number}` });
    await this.host.invoke('console', 'harness_session_send', { conversation_id: conversationId, text: record.history.briefSnapshot });
    page.workspace = { threadId: thread.id, branch: thread.branch, archived: false, conversationId };
    page.run.phase = 'running';
    page.run.startedAtMs = this.host.state.nowMs;
    page.events.push({ atMs: this.host.state.nowMs, kind: 'started', code: null, text: `Run #${page.run.number} started.` });
    const current = this.host.state.loops.definitions.find((item) => item.loopId === definition.loopId);
    if (current?.latestRunId === page.run.id) current.latestRunPhase = 'running';
    await this.host.emit('exec://loop-run-changed', { runId: page.run.id });
    await this.host.emit('exec://loops-changed', {});
  }
}
