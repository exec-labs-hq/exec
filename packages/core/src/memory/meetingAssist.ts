/**
 * MeetingAssistController — meeting-assist infrastructure hooks (feature
 * spec T13 / "Meeting Assist Planning"). This is infrastructure only: NOT
 * full meeting mode, NOT transcript persistence, NOT a UI. It gives future
 * meeting-mode UI something real to call.
 *
 * Product contract this enforces:
 *   - a short ROLLING listen buffer, bounded by both char count and age —
 *     never a growing transcript;
 *   - candidate memory prefetch from that buffer, same candidate-only/
 *     validate-before-use discipline as voice-turn prefetch
 *     (`memory/prefetch.ts`);
 *   - `getContext()` is the hotkey/explicit-ask seam: bounded, validated,
 *     provenance-rich context/talking points, computed on demand;
 *   - durable memory writes are NEVER automatic. `commitNote()` is the only
 *     path to persistence, and it always requires an explicit caller (user
 *     hotkey action or an already-approved high-confidence summary policy —
 *     neither exists yet, so nothing calls this without a human step above
 *     it today).
 *   - `stop()` (and a fresh `start()`) discards the rolling buffer — nothing
 *     survives a meeting-assist session by default.
 */

import type { MemoryClient } from './MemoryClient.js';
import type { MemoryWriteQueue } from './MemoryWriteQueue.js';
import { shouldPrefetch, validatePrefetch } from './prefetch.js';
import { extractEntities } from './entities.js';
import type { MemoryScope, MemorySearchHit, MemoryWriteJob } from './types.js';

export interface MeetingAssistOptions {
  /** Rolling buffer char budget. Default 4000 (~a few minutes of speech). */
  maxBufferChars?: number;
  /** Rolling buffer age budget in ms. Default 5 minutes. */
  maxBufferMs?: number;
}

const DEFAULT_MAX_BUFFER_CHARS = 4000;
const DEFAULT_MAX_BUFFER_MS = 5 * 60_000;
/** Meeting-assist prefetch epochs live in a disjoint numeric range from
 * per-turn epochs (which start at 1 and increment slowly) so a rolling
 * meeting session can never collide with — or get invalidated/served by — an
 * unrelated voice turn's prefetch cache entry. */
const MEETING_EPOCH_BASE = 1_000_000_000;

interface BufferEntry {
  text: string;
  ts: number;
}

let meetingEpochCounter = 0;

export class MeetingAssistController {
  private buffer: BufferEntry[] = [];
  private active_ = false;
  private lastPrefetchText = '';
  private epoch = 0;
  private readonly maxBufferChars: number;
  private readonly maxBufferMs: number;

  constructor(
    private readonly memory: MemoryClient,
    private readonly scope: MemoryScope,
    private readonly queue: MemoryWriteQueue,
    opts: MeetingAssistOptions = {},
  ) {
    this.maxBufferChars = opts.maxBufferChars ?? DEFAULT_MAX_BUFFER_CHARS;
    this.maxBufferMs = opts.maxBufferMs ?? DEFAULT_MAX_BUFFER_MS;
  }

  get active(): boolean {
    return this.active_;
  }

  /** Turn meeting assist on. Always starts from an empty rolling buffer and a
   * fresh prefetch epoch (feature spec: "short rolling listen buffer"). */
  start(): void {
    this.active_ = true;
    this.buffer = [];
    this.lastPrefetchText = '';
    meetingEpochCounter += 1;
    this.epoch = MEETING_EPOCH_BASE + meetingEpochCounter;
  }

  /** Turn meeting assist off and discard the rolling buffer. Nothing here
   * persists anything — that's `commitNote()`'s job, and only if a caller
   * explicitly chose to call it earlier. */
  stop(): void {
    this.active_ = false;
    this.buffer = [];
    this.lastPrefetchText = '';
  }

  /** Feed one finalized phrase/utterance into the rolling buffer. No-op
   * unless meeting assist is active. Best-effort prefetches a candidate set
   * for the current buffer content when it looks "stable enough" to be worth
   * a speculative search (same gate voice-turn prefetch uses). */
  ingest(text: string): void {
    if (!this.active_ || !text.trim()) return;
    const now = Date.now();
    this.buffer.push({ text: text.trim(), ts: now });
    this.trim(now);

    const rolling = this.rollingText();
    if (shouldPrefetch(this.lastPrefetchText, rolling)) {
      this.lastPrefetchText = rolling;
      void this.memory
        .prefetch({ partial: rolling, epoch: this.epoch, scope: this.scope })
        .catch(() => undefined);
    }
  }

  /** Current rolling buffer as one string (most-recent-last). */
  rollingText(): string {
    return this.buffer.map((b) => b.text).join(' ');
  }

  /**
   * Hotkey / explicit-ask seam: bounded, validated context for "what's
   * relevant right now" — never called automatically, and never returns
   * anything that hasn't passed the same final-transcript-style validation
   * voice-turn prefetch uses (here: validated against the CURRENT rolling
   * buffer, since there's no single "final transcript" in a live meeting).
   */
  async getContext(limit = 8): Promise<MemorySearchHit[]> {
    const text = this.rollingText();
    if (!text.trim()) return [];
    const entities = extractEntities(text);

    const [searched, prefetched] = await Promise.all([
      this.memory
        .search({
          query: text.slice(-400),
          filters: { entities: entities.length ? entities : undefined },
          limit,
        })
        .catch(() => [] as MemorySearchHit[]),
      this.memory
        .consumePrefetch({ finalText: text, epoch: this.epoch, scope: this.scope })
        .catch(() => [] as MemorySearchHit[]),
    ]);
    const validated = prefetched.filter((hit) => validatePrefetch(hit, text, this.scope));
    return dedupe([...searched, ...validated]).slice(0, limit);
  }

  /**
   * The ONLY path to a durable meeting-assist write. Always explicit (a user
   * hotkey action, or a future approved high-confidence-summary policy —
   * neither wired to call this automatically today). Enqueues through the
   * same bounded/async `MemoryWriteQueue` every other write uses; never
   * awaited on any hot path.
   */
  commitNote(text: string, opts: { tags?: string[]; importance?: number } = {}): void {
    const trimmed = text.trim();
    if (!trimmed) return;
    const job: MemoryWriteJob = {
      id: `meeting-${this.scope.sessionId ?? this.scope.userId}-${Date.now()}`,
      priority: 'normal',
      node: {
        kind: 'fact',
        text: trimmed,
        source: { kind: 'meeting' },
        scope: this.scope,
        entities: extractEntities(trimmed),
        tags: opts.tags ?? [],
        importance: opts.importance ?? 0.5,
        refs: [],
        provenance: {},
      },
    };
    this.queue.enqueue(job);
  }

  private trim(now: number): void {
    while (this.buffer.length && now - this.buffer[0].ts > this.maxBufferMs) {
      this.buffer.shift();
    }
    while (this.buffer.length > 1 && this.currentChars() > this.maxBufferChars) {
      this.buffer.shift();
    }
  }

  private currentChars(): number {
    return this.buffer.reduce((sum, b) => sum + b.text.length + 1, 0);
  }
}

function dedupe(hits: MemorySearchHit[]): MemorySearchHit[] {
  const seen = new Set<string>();
  const out: MemorySearchHit[] = [];
  for (const h of hits) {
    if (seen.has(h.id)) continue;
    seen.add(h.id);
    out.push(h);
  }
  return out;
}
