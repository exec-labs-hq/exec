/**
 * Native rollout log reader for Codex session reconciliation.
 *
 * Scans `~/.codex/sessions/.../rollout-*-<nativeSessionId>.jsonl` for completed
 * turn items and projects them into the Exec ledger as durable upserts with
 * canonical keys matching live stream time and `recovered: true`.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

import { AdapterError, type AdapterSession } from '../../adapter.js';
import type { HarnessEvent } from '../../protocol.js';
import {
  type ArtifactContentClient,
  inlinePreparedBlocks,
  itemUpsert,
  persistPreparedArtifacts,
  prepareTextBlock,
} from '../../transcriptV2.js';
import {
  codexCanonicalKey,
  codexItemBlocks,
  codexSemanticType,
  type CodexSession,
  normalizeActivityStatus,
} from './adapter.js';
import { mapItemStatus, mapItemToActivity } from './capabilities.js';
import type { CodexThreadItem } from './protocol.js';

export function findCodexRolloutFilePath(
  nativeSessionId: string,
  codexHome?: string,
): string | null {
  const root = codexHome ?? process.env.CODEX_HOME ?? path.join(os.homedir(), '.codex');
  const sessionsDir = path.join(root, 'sessions');
  if (!fs.existsSync(sessionsDir)) return null;

  const queue = [sessionsDir];
  while (queue.length > 0) {
    const dir = queue.shift()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => b.name.localeCompare(a.name));
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        queue.push(fullPath);
      } else if (
        entry.isFile()
        && entry.name.endsWith('.jsonl')
        && entry.name.includes(nativeSessionId)
      ) {
        return fullPath;
      }
    }
  }
  return null;
}

export function extractAgentMessageText(item: Record<string, unknown>): string {
  if (Array.isArray(item.content)) {
    return item.content
      .map((c: unknown) => {
        if (typeof c === 'string') return c;
        if (!c || typeof c !== 'object') return '';
        const candidate = c as { type?: string; text?: string; value?: string };
        if (typeof candidate.text === 'string') return candidate.text;
        if (typeof candidate.value === 'string') return candidate.value;
        return '';
      })
      .join('');
  }
  if (typeof item.text === 'string') {
    return item.text;
  }
  if (typeof item.value === 'string') {
    return item.value;
  }
  return '';
}

export function normalizeRolloutItem(raw: Record<string, unknown>): CodexThreadItem {
  const rawType = typeof raw.type === 'string' ? raw.type : '';
  const typeMap: Record<string, string> = {
    UserMessage: 'userMessage',
    AgentMessage: 'agentMessage',
    Reasoning: 'reasoning',
    CommandExecution: 'commandExecution',
    FileChange: 'fileChange',
    McpToolCall: 'mcpToolCall',
    DynamicToolCall: 'dynamicToolCall',
    WebSearch: 'webSearch',
    ImageView: 'imageView',
    Plan: 'plan',
    ContextCompaction: 'contextCompaction',
  };
  const type = typeMap[rawType] ?? rawType;
  return {
    ...raw,
    id: typeof raw.id === 'string' ? raw.id : '',
    type,
    aggregatedOutput: typeof raw.aggregatedOutput === 'string'
      ? raw.aggregatedOutput
      : (typeof raw.stdout === 'string' ? raw.stdout : undefined),
  } as unknown as CodexThreadItem;
}

export async function parseCodexRollout(
  filePath: string,
  targetNativeSessionId: string,
  targetTurnId?: string,
): Promise<{ turnId: string | null; items: Record<string, unknown>[] }> {
  const items: Record<string, unknown>[] = [];
  const turnId = await streamCodexRollout(
    filePath,
    targetNativeSessionId,
    targetTurnId,
    async (item) => { items.push(item); },
  );
  return { turnId, items };
}

/**
 * Visit only the completed items for one Codex turn. An explicit turn streams
 * in one pass; finding the latest turn requires a small first pass for its id.
 */
export async function streamCodexRollout(
  filePath: string,
  targetNativeSessionId: string,
  targetTurnId: string | undefined,
  onItem: (item: Record<string, unknown>, turnId: string) => Promise<void>,
): Promise<string | null> {
  let resolvedTurnId = targetTurnId ?? null;
  if (!resolvedTurnId) {
    await scanCodexRollout(filePath, targetNativeSessionId, (turnId) => {
      resolvedTurnId = turnId;
    });
  }
  if (!resolvedTurnId) return null;
  await scanCodexRollout(filePath, targetNativeSessionId, async (turnId, item) => {
    if (turnId === resolvedTurnId && item) await onItem(item, turnId);
  });
  return resolvedTurnId;
}

async function scanCodexRollout(
  filePath: string,
  targetNativeSessionId: string,
  visit: (turnId: string, item?: Record<string, unknown>) => void | Promise<void>,
): Promise<void> {
  const fileStream = fs.createReadStream(filePath, { encoding: 'utf-8' });
  const rl = readline.createInterface({ input: fileStream, crlfDelay: Infinity });
  try {
    for await (const line of rl) {
      if (!line.trim()) continue;
      let record: Record<string, unknown>;
      try {
        record = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }
      if (record.type === 'event_msg' && typeof record.payload === 'object' && record.payload !== null) {
        const payload = record.payload as Record<string, unknown>;
        if (payload.type === 'item_completed') {
          const threadId = typeof payload.thread_id === 'string' ? payload.thread_id : undefined;
          const turnId = typeof payload.turn_id === 'string' ? payload.turn_id : undefined;
          const item = typeof payload.item === 'object' && payload.item !== null
            ? payload.item as Record<string, unknown>
            : undefined;
          if (threadId && threadId !== targetNativeSessionId) continue;
          if (turnId) await visit(turnId, item);
        }
      }
    }
  } finally {
    rl.close();
  }
}

export async function reconcileCodexSession(
  session: AdapterSession,
  bound: CodexSession,
  execTurnId: string,
  _reason: string,
  content: ArtifactContentClient | undefined,
  emit: (turnId: string, eventId: string, event: HarnessEvent) => Promise<void>,
  codexHome?: string,
  nativeTurnId?: string,
): Promise<void> {
  if (session.transcriptProtocol !== 'v2') {
    throw new AdapterError(
      'unsupported_capability',
      'This Codex conversation uses the legacy transcript.',
    );
  }
  if (!bound.nativeSessionId) {
    throw new AdapterError(
      'unknown_session',
      'This Codex conversation is not ready yet.',
      true,
    );
  }

  const rolloutPath = findCodexRolloutFilePath(bound.nativeSessionId, codexHome);
  if (!rolloutPath) {
    throw new AdapterError(
      'unknown_session',
      'Codex session history file was not found on disk.',
      true,
    );
  }

  const mappedTurnId = bound.turnIdMap.get(execTurnId);
  if (nativeTurnId !== undefined && (
    typeof nativeTurnId !== 'string' || nativeTurnId.length === 0 || nativeTurnId.length > 1024
    || (mappedTurnId !== undefined && mappedTurnId !== nativeTurnId)
  )) {
    throw new AdapterError('invalid_request', 'The native turn does not match this task.', false);
  }
  const targetTurnId = nativeTurnId ?? mappedTurnId;
  if (!targetTurnId) {
    throw new AdapterError('unknown_session', 'This task has no verified native turn to restore.', false);
  }
  let observed = false;
  await streamCodexRollout(rolloutPath, bound.nativeSessionId, targetTurnId, async (rawItem, turnId) => {
    observed = true;
    const item = normalizeRolloutItem(rawItem);
    if (item.type === 'userMessage' || item.type === 'reasoning') {
      return;
    }

    if (item.type === 'agentMessage') {
      const text = extractAgentMessageText(rawItem);
      if (text.length > 0) {
        const canonicalKey = codexCanonicalKey(turnId, item.id);
        const prepared = [prepareTextBlock('text', 'assistant.text', text, 1)];
        await emit(turnId, `upsert:${canonicalKey}:1`, itemUpsert({
          canonicalKey,
          nativeItemId: item.id,
          revision: 1,
          semanticType: 'assistant.message',
          normalizedStatus: 'succeeded',
          blocks: inlinePreparedBlocks(canonicalKey, prepared),
          recovered: true,
        }));
        await persistPreparedArtifacts(content, session, execTurnId, canonicalKey, prepared);
      }
      return;
    }

    const activity = mapItemToActivity(item);
    if (activity !== null) {
      const canonicalKey = codexCanonicalKey(turnId, item.id);
      const prepared = codexItemBlocks(item, 1, true);
      await emit(turnId, `upsert:${canonicalKey}:1`, itemUpsert({
        canonicalKey,
        nativeItemId: item.id,
        revision: 1,
        semanticType: codexSemanticType(item.type),
        title: activity.label,
        normalizedStatus: normalizeActivityStatus(mapItemStatus(item.status, true)),
        blocks: inlinePreparedBlocks(canonicalKey, prepared),
        recovered: true,
      }));
      await persistPreparedArtifacts(content, session, execTurnId, canonicalKey, prepared);
    }
  });
  if (!observed) {
    throw new AdapterError('unknown_session', 'The native history for this task is unavailable.', true);
  }
}
