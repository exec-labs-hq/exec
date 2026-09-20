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
  const fileStream = fs.createReadStream(filePath, { encoding: 'utf-8' });
  const rl = readline.createInterface({ input: fileStream, crlfDelay: Infinity });

  const events: Array<{ turnId: string; item: Record<string, unknown> }> = [];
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
          if (item && turnId) {
            events.push({ turnId, item });
          }
        }
      }
    }
  } finally {
    rl.close();
  }

  const resolvedTurnId = targetTurnId ?? (events.length > 0 ? events[events.length - 1].turnId : null);
  const items = resolvedTurnId
    ? events.filter((e) => e.turnId === resolvedTurnId).map((e) => e.item)
    : [];
  return { turnId: resolvedTurnId, items };
}

export async function reconcileCodexSession(
  session: AdapterSession,
  bound: CodexSession,
  execTurnId: string,
  _reason: string,
  content: ArtifactContentClient | undefined,
  emit: (turnId: string, eventId: string, event: HarnessEvent) => Promise<void>,
  codexHome?: string,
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

  const targetTurnId = bound.turnIdMap.get(execTurnId) ?? bound.activeTurnId ?? undefined;
  const { turnId, items } = await parseCodexRollout(
    rolloutPath,
    bound.nativeSessionId,
    targetTurnId,
  );

  if (!turnId || items.length === 0) {
    return;
  }

  for (const rawItem of items) {
    const item = normalizeRolloutItem(rawItem);
    if (item.type === 'userMessage' || item.type === 'reasoning') {
      continue;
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
      continue;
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
  }
}
