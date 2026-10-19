import type { ChatProcessing, ChatProcessingState } from '../../ui/features/memory/model/chat-processing.js';
import type { BackgroundItem, ProcessingChat, ProcessingStatus } from '../../ui/features/memory/model/processing.js';
import type { TrajectoryRecord } from '../../ui/features/memory/model/types.js';
import type { PlaywrightTauriHost } from './tauri-host.js';

type Chat = Pick<TrajectoryRecord, 'id' | 'native_session_id' | 'harness_id' | 'project_id'>;

const UNCONFIRMED = 'idempotency_outcome_unknown';
const ATTENTION: readonly ChatProcessingState[] = ['needs_you', 'couldnt_finish'];
const IN_WORK: readonly ChatProcessingState[] = [...ATTENTION, 'processing', 'waiting'];
const RANK: Record<ChatProcessingState, number> = {
  needs_you: 0, couldnt_finish: 0, processing: 1, waiting: 2, skipped: 3, done: 3,
};

/**
 * Stands in for the daemon's per-chat processing state. It follows the same
 * contract as the Rust projection: actions answer with the chat's new state,
 * and a chat that cannot be started or skipped is returned unchanged. Tests
 * play the background driver by calling `set`.
 */
export class MemoryProcessingFake {
  private readonly work: BackgroundItem[] = [];
  private readonly chats = new Map<string, ChatProcessing>();
  private trajectories: readonly Chat[] = [];

  get background(): readonly BackgroundItem[] {
    return this.work;
  }

  /** Adds an import or search-index job, which belongs to Exec rather than to a chat. */
  addBackground(item: Pick<BackgroundItem, 'id' | 'kind' | 'title' | 'state'> & Partial<BackgroundItem>): void {
    this.work.push({ harness_id: null, progress: null, blocked_reason: null, next_try_at: null, last_error_at: null, ...item });
  }

  /** What a retry does to a job, as the daemon does it. */
  retryBackground(id: string): void {
    const job = this.work.find((candidate) => candidate.id === id);
    if (job?.kind === 'index' && (job.state === 'failed' || job.state === 'blocked')) {
      Object.assign(job, { state: 'queued', blocked_reason: null });
    }
  }

  bind(trajectories: readonly Chat[]): void {
    this.trajectories = trajectories;
    // A chat nothing has run for is waiting for the automatic schedule, and may be started early.
    for (const trajectory of trajectories) if (!this.chats.has(trajectory.id)) this.set(trajectory.id, 'waiting', { can_process: true });
  }

  /** Moves a chat to a state, filling the flags the daemon would compute for it. */
  set(id: string, state: ChatProcessingState, extra: Partial<ChatProcessing> = {}): ChatProcessing {
    const { result, ...rest } = extra;
    const chat: ChatProcessing = {
      trajectory_id: id, state, stage: null, progress: null, reason: null, next_try_at: null,
      can_process: state !== 'processing' && state !== 'waiting' && rest.reason !== UNCONFIRMED,
      can_skip: state !== 'skipped' && state !== 'done',
      new_activity: false, ...rest,
      result: result ?? null,
    };
    this.chats.set(id, chat);
    return chat;
  }

  get(id: string): ChatProcessing | undefined {
    return this.chats.get(id);
  }

  process(id: string): ChatProcessing {
    const chat = this.require(id);
    return chat.can_process ? this.set(id, 'waiting') : chat;
  }

  skip(id: string): ChatProcessing {
    const chat = this.require(id);
    return chat.can_skip
      ? this.set(id, 'skipped', { reason: chat.reason === UNCONFIRMED ? UNCONFIRMED : null })
      : chat;
  }

  status(projectId: string | null): ProcessingStatus {
    const chats = this.trajectories
      .filter((trajectory) => projectId === null || trajectory.project_id === projectId)
      .map((trajectory): ProcessingChat => ({
        native_session_id: trajectory.native_session_id,
        harness_id: trajectory.harness_id,
        project_id: trajectory.project_id ?? null,
        processing: this.require(trajectory.id),
      }));
    const byState = (states: readonly ChatProcessingState[]) =>
      chats.filter((chat) => states.includes(chat.processing.state));
    return {
      chats: byState(IN_WORK).sort((a, b) => RANK[a.processing.state] - RANK[b.processing.state]),
      more_chats: 0,
      recent: byState(['done']),
      background: this.work,
      writer: { harness_id: 'codex', model: 'gpt-5.2-codex' },
      lessons_today: { used: 1, limit: 10 },
    };
  }

  private require(id: string): ChatProcessing {
    const chat = this.trajectories.some((trajectory) => trajectory.id === id) ? this.chats.get(id) : undefined;
    if (!chat) throw { code: 'not_found', message: 'Chat not found', retryable: false };
    return chat;
  }
}

export function registerMemoryProcessing(host: PlaywrightTauriHost, trajectories: readonly Chat[]): MemoryProcessingFake {
  const fake = host.state.memory.processing;
  fake.bind(trajectories);
  host.registerHandler('memory_processing_status', async (args) => fake.status((args.project_id as string | null) ?? null));
  host.registerHandler('memory_chat_processing', async (args) => {
    const ids = new Set(args.trajectory_ids as string[]);
    return trajectories.filter((trajectory) => ids.has(trajectory.id)).map((trajectory) => fake.get(trajectory.id));
  });
  host.registerHandler('memory_trajectory_process', async (args) => fake.process(String(args.trajectory_id)));
  host.registerHandler('memory_trajectory_skip', async (args) => fake.skip(String(args.trajectory_id)));
  host.registerHandler('memory_processing_retry', async (args) => {
    fake.retryBackground(String(args.job_id));
    return { accepted: true };
  });
  return fake;
}
