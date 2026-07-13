/**
 * ContextManager — owns the provider-agnostic conversation, the system prompt,
 * usage accounting, and the context window (impl guide §8). Doubles as the
 * Session view passed to tools and hooks.
 *
 * Compaction is stubbed for the core: nearLimit() reports fullness; compact()
 * is a no-op placeholder until build order step 7.
 */

import { resolveBrainModel, type VoxConfig } from '../config.js';
import type { ApprovalMode, Message, Session, Usage } from './types.js';
import type { SkillMeta } from './registries/SkillRegistry.js';
import { NullMemoryClient, type MemoryClient } from '../memory/MemoryClient.js';
import type { MemoryScope } from '../memory/types.js';

export class ContextManager implements Session {
  readonly messages: Message[] = [];
  approvalMode: ApprovalMode;
  model: string;
  readonly memory: MemoryClient;
  readonly memoryScope: MemoryScope;
  private usage: Usage = {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
  };
  private skills: SkillMeta[] = [];

  constructor(
    readonly cwd: string,
    readonly config: VoxConfig,
    private contextWindow = 200_000,
    opts: { memory?: MemoryClient; sessionId?: string } = {},
  ) {
    this.approvalMode = config.approvalMode;
    this.model = resolveBrainModel(config);
    this.memory = opts.memory ?? new NullMemoryClient();
    this.memoryScope = {
      kind: 'session',
      userId: config.memoryUserId,
      workspaceId: cwd,
      sessionId: opts.sessionId,
    };
  }

  setSkillCatalog(skills: SkillMeta[]): void {
    this.skills = skills;
  }

  systemPrompt(): string {
    const lines = [
      'You are Vox, a voice-first coding agent operating in a terminal project.',
      `Working directory: ${this.cwd}.`,
      'Use the provided tools to inspect and modify the project. Prefer small,',
      'verifiable steps.',
      'Assert an action is done only after its tool result confirms success.',
      '',
      'Voice response contract:',
      '- Always begin your spoken response with a single short acknowledgement',
      '  word ("Sure", "Yes", "Got it", "Okay", "Right") as the very first token.',
      '  This word must come before anything else — it lets audio start instantly.',
      '- Put only the short spoken lead inside <spoken>...</spoken>.',
      '- Spoken text must be one natural sentence or question, 40-80 characters when possible.',
      '- Put detailed explanations, code, commands, and lists outside <spoken> tags.',
      '- If the user needs a decision, ask one concise spoken question first.',
      '- Do not read long answers aloud.',
    ];
    if (this.skills.length) {
      lines.push('', 'Available skills (call load_skill to use one):');
      for (const s of this.skills) lines.push(`- ${s.name}: ${s.description}`);
    }
    return lines.join('\n');
  }

  /** Recent-verbatim window. Compaction (summary + tail) lands in step 7. */
  window(): Message[] {
    return this.messages;
  }

  push(m: Message): void {
    this.messages.push(m);
  }

  /** Drop the whole conversation, keeping the system prompt/model/config. Used
   * when a session is reset (e.g. leaving onboarding) so the next turn starts
   * with no memory of the practice exchange. */
  reset(): void {
    this.messages.length = 0;
  }

  addUsage(u: Partial<Usage>): void {
    this.usage.inputTokens += u.inputTokens ?? 0;
    this.usage.outputTokens += u.outputTokens ?? 0;
    this.usage.cacheReadTokens += u.cacheReadTokens ?? 0;
    this.usage.cacheWriteTokens += u.cacheWriteTokens ?? 0;
  }

  usageSnapshot(): Usage {
    return { ...this.usage };
  }

  /** Context-window fullness in [0,1] — drives the orb usage ring. */
  fullness(): number {
    const used = this.usage.inputTokens + this.usage.outputTokens;
    return Math.min(1, used / this.contextWindow);
  }

  nearLimit(): boolean {
    return this.fullness() > 0.75;
  }

  private runningSummary = '';
  private readonly keepTail = 6;

  /**
   * Fold older turns into a running summary, keeping the recent tail verbatim
   * (impl guide §8). Boundary-safe: cuts only at a user-text message (a turn
   * start) so no tool_use is ever orphaned from its tool_result. Returns the
   * number of messages folded (0 if nothing compacted).
   */
  async compact(): Promise<number> {
    const msgs = this.messages;
    if (msgs.length <= this.keepTail) return 0;

    let cut = msgs.length - this.keepTail;
    while (cut < msgs.length && !isTurnStart(msgs[cut])) cut++;
    if (cut <= 0 || cut >= msgs.length) return 0;

    const dropped = msgs.slice(0, cut);
    this.runningSummary = summarizeMessages(dropped, this.runningSummary);

    const boundary = msgs[cut];
    boundary.content =
      `[Earlier conversation summarized]\n${this.runningSummary}\n\n---\n` +
      `Current request: ${boundary.content as string}`;
    msgs.splice(0, cut);
    return dropped.length;
  }
}

function isTurnStart(m: Message): boolean {
  return m.role === 'user' && typeof m.content === 'string';
}

/** Heuristic, deterministic summary of dropped messages (no extra LLM call). */
function summarizeMessages(dropped: Message[], prior: string): string {
  const lines: string[] = [];
  if (prior) lines.push(prior);
  for (const m of dropped) {
    if (typeof m.content === 'string') {
      if (m.content.trim()) lines.push(`- ${m.role}: ${clip(m.content)}`);
      continue;
    }
    for (const b of m.content) {
      if (b.type === 'text' && b.text.trim()) lines.push(`- assistant: ${clip(b.text)}`);
      else if (b.type === 'tool_use') lines.push(`- called ${b.name}`);
    }
  }
  return lines.slice(-40).join('\n');
}

function clip(s: string, max = 160): string {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max) + '…' : t;
}
