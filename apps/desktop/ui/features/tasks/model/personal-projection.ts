import type { HarnessLedgerItem, HarnessLedgerTurn } from '../../../entities/harness/model/ledger.js';
import {
  assistantMessageKey,
  harnessErrorMessage,
  parseMessageAttachments,
  type PendingHarnessDecision,
  type SettledHarnessDecision,
} from '../../conversations/transcript/public.js';
import type { RunView } from '../../orchestration/public.js';
import { claimedWorkerIds } from './personal-delegation-refs.js';
import { canonicalId, inventoryResults } from './personal-results.js';
import type { PersonalContent, PersonalDecision, PersonalMessage } from './personal-types.js';
import { buildGroup, ownRun, type QuestionsByWorker } from './personal-work-groups.js';

const FALLBACK_TURN_FAILURE = 'This task could not finish. Try again.';

export interface PersonalProjectionInput {
  /** The chat this projection belongs to; a Run for any other conversation is ignored. */
  conversationId?: string;
  run?: RunView | null;
  turns?: readonly HarnessLedgerTurn[];
  /** True while earlier history is not loaded, so finished unanchored work waits for it. */
  hasOlder?: boolean;
  pending?: ReadonlyMap<string, PendingHarnessDecision>;
  settled?: ReadonlyMap<string, SettledHarnessDecision>;
  questions?: QuestionsByWorker;
}

function message(item: HarnessLedgerItem): PersonalMessage | null {
  const human = item.kind === 'user_message' && item.source === 'user'
    && (item.contentOrigin === undefined || item.contentOrigin === 'human_provided');
  const assistant = item.kind === 'assistant_message' && item.source === 'harness'
    && (item.contentOrigin === undefined || item.contentOrigin === 'harness_generated');
  if ((!human && !assistant) || !item.textContent) return null;
  if (assistant) {
    const viewKey = assistantMessageKey(item);
    return { kind: 'message', id: item.id, role: 'assistant', text: item.textContent, createdAt: item.createdAt, ...(viewKey ? { viewKey } : {}) };
  }
  const parsed = parseMessageAttachments(item.textContent);
  if (!parsed.cleanPrompt && !parsed.hasAttachments) return null;
  return { kind: 'message', id: item.id, role: 'user', text: parsed.cleanPrompt,
    ...(parsed.hasAttachments ? { attachments: parsed.attachments.map((a) => ({
      name: a.name, ...(a.path ? { path: a.path } : {}), ...(a.isPastedText ? { isPastedText: true } : {}) })) } : {}) };
}

function decision(item: HarnessLedgerItem, input: PersonalProjectionInput): PersonalDecision | null {
  const pending = input.pending?.get(item.id);
  if (pending) {
    const approval = pending.kind === 'approval';
    return { kind: 'decision', id: item.id, decision: pending.kind, state: 'pending',
      prompt: approval ? pending.request.title : pending.request.prompt, answer: '' };
  }
  const settled = input.settled?.get(item.id);
  return settled ? { kind: 'decision', id: item.id, decision: settled.kind, state: 'answered',
    prompt: settled.prompt, answer: settled.answer } : null;
}

/**
 * Pure allowlist over the chat's own ledger. Tool rows, reasoning, injected and
 * worker chatter never enter the result, so nothing downstream can leak them.
 */
export function projectPersonalContent(items: readonly HarnessLedgerItem[], input: PersonalProjectionInput = {}): PersonalContent[] {
  const owned = ownRun(input.run, input.conversationId);
  const questions = input.questions ?? new Map();
  const shown = new Set<string>();
  const taken = new Set<string>();
  const out: PersonalContent[] = [];
  const visibleOutcomeTurnIds = new Set<string>();
  // Ledger sequence is the only ordering; timestamps are never consulted.
  for (const item of [...items].sort((a, b) => a.sequence - b.sequence)) {
    if (item.parentItemId !== null) continue;
    if (item.kind === 'approval_request' || item.kind === 'question') {
      const entry = decision(item, input);
      if (entry) out.push(entry);
      continue;
    }
    if (item.kind === 'error') {
      if (item.turnId) visibleOutcomeTurnIds.add(item.turnId);
      out.push({ kind: 'error', id: item.id, message: harnessErrorMessage(item) });
      continue;
    }
    const entry = message(item);
    if (entry) {
      if (entry.role === 'assistant' && item.turnId) visibleOutcomeTurnIds.add(item.turnId);
      out.push(entry);
      continue;
    }
    if (!owned) continue;
    // Claims are corroborated: only direct children of the owned root can anchor.
    const top = claimedWorkerIds(item).flatMap((id) => {
      const worker = owned.byId.get(id);
      return worker && canonicalId(worker.parentWorkerId ?? '') === owned.rootId ? [worker] : [];
    });
    const group = buildGroup(item.id, false, owned, top, questions, shown, taken);
    if (group) out.push(group);
  }
  for (const turn of [...(input.turns ?? [])].sort((a, b) => a.ordinal - b.ordinal)) {
    if (turn.terminalState === 'failed' && !visibleOutcomeTurnIds.has(turn.id)) {
      const userIdx = out.findIndex((entry) => entry.kind === 'message' && entry.id === turn.userItemId);
      const fallback: PersonalContent = { kind: 'error', id: `turn-error:${turn.id}`, message: FALLBACK_TURN_FAILURE };
      if (userIdx >= 0) out.splice(userIdx + 1, 0, fallback);
      else out.push(fallback);
    }
  }
  if (!owned) return out;
  const waiting = (owned.childrenOf.get(owned.rootId) ?? []).filter((w) => !shown.has(canonicalId(w.id))
    && !(input.hasOlder && ['ready', 'stopped', 'failed'].includes(w.liveness)));
  const pending = buildGroup('pending', true, owned, waiting, questions, shown, taken);
  if (pending) out.push(pending);
  out.push(...inventoryResults(input.run?.personalResources, taken));
  return out;
}
