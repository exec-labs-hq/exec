import type { PlaywrightTauriHost } from './tauri-host.js';
import { registerBotEngineHandler, type FixtureBotIdentity } from './harness-bot-engine-handler.js';
import { registerEmptyPersonalChat } from './personal-resource-handlers.js';
import { registerAgentSessionHandlers } from './workspace-agent-sessions.js';
import { scheduleAssistantStream } from './workspace-assistant-stream.js';
import {
  beginTurn, newConversation, openWindow, recordHarnessEvent, snapshotWindow, type Conversation,
} from './workspace-conversation-ledger.js';

export const HARNESS_MODELS = [
  { id: 'gpt-5.2-codex', displayName: 'GPT-5.2 Codex', isDefault: true, efforts: [{ id: 'low' }, { id: 'medium' }, { id: 'high' }], defaultEffort: 'high' },
  { id: 'gpt-5.2-mini', displayName: 'GPT-5.2 Mini', isDefault: false, efforts: [{ id: 'low' }, { id: 'medium' }], defaultEffort: 'medium' },
];

export const HARNESS_CAPABILITIES = {
  authentication: 'both' as const, modelSelection: 'in_session' as const, commandDiscovery: 'dynamic' as const,
  executableCommands: true, approvals: 'native_interactive' as const, persistentSessions: true,
  interrupt: true, questions: true, pluginsOrExtensions: true,
  terminalAssistantContract: 'required' as const, nativeReconciliation: 'full' as const,
};

export const HARNESS_COMMANDS = [
  { id: 'review', slash: '/review', title: 'Review', description: 'Run code review on current changes', executable: true },
  { id: 'plan', slash: '/plan', title: 'Plan', description: 'Draft an implementation plan', executable: true },
];

const DEFAULT_HARNESS_INVENTORY = {
  op: 'inventory.refresh' as const,
  items: [
    {
      harnessId: 'codex', displayName: 'Codex', tier: 'A' as const, enabled: true, detected: true,
      version: '0.45.0', readiness: 'ready' as const, adapterVersion: '1.0.0', capabilities: HARNESS_CAPABILITIES,
      configuration: [
        { id: 'executable_path', title: 'Executable path', kind: 'executable_path' as const, satisfied: true, detail: '/opt/homebrew/bin/codex' },
        { id: 'api_key', title: 'API key', kind: 'api_key' as const, satisfied: true },
        { id: 'sign_in', title: 'Account sign-in', kind: 'sign_in' as const, satisfied: true },
      ],
      models: HARNESS_MODELS, supportsLoops: true,
    },
    {
      harnessId: 'claude_code', displayName: 'Claude Code', tier: 'A' as const, enabled: true, detected: true,
      version: '1.0.24', readiness: 'ready' as const, adapterVersion: '1.0.0', capabilities: HARNESS_CAPABILITIES,
      configuration: [{ id: 'executable_path', title: 'Executable path', kind: 'executable_path' as const, satisfied: true, detail: '/opt/homebrew/bin/claude' }],
      models: [{ id: 'claude-opus-4-5', displayName: 'Claude Opus 4.5', isDefault: true, efforts: [{ id: 'medium' }, { id: 'high' }], defaultEffort: 'high' }],
      supportsLoops: true,
    },
  ],
};

export function buildSessionReadyResult(conversationId: string, threadId = 'wt-main', harnessId = 'codex', modelId: string | null = 'gpt-5.2-codex') {
  return {
    op: 'session.ready' as const, reused: false,
    binding: {
      sessionId: conversationId, threadId, harnessId, nativeSessionId: `native_${conversationId}`,
      modelId: modelId ?? 'gpt-5.2-codex', worktreePath: '/workspace/.exec-threads/repo-1/wt-main',
      adapterVersion: '1.0.0', bindingGeneration: 1, phase: 'ready' as const,
    },
    capabilities: HARNESS_CAPABILITIES, models: HARNESS_MODELS, commands: HARNESS_COMMANDS,
  };
}

export function registerHarnessAndTaskHandlers(host: PlaywrightTauriHost): void {
  const inventory = structuredClone(DEFAULT_HARNESS_INVENTORY);
  const conversations = new Map<string, Conversation>();
  let convSeq = 1;

  const ensureConversation = (conversationId: string, threadId = 'wt-main', title = 'Playwright Integration', seeded = true) => {
    let existing = conversations.get(conversationId);
    if (!existing) {
      existing = newConversation(conversationId, threadId, title, host.state.nowSec, seeded);
      conversations.set(conversationId, existing);
    }
    return existing;
  };

  ensureConversation('conv-main', 'wt-main', 'Playwright Integration');
  ensureConversation('conv-worker-1', 'wt-main', 'Verify auth module');
  ensureConversation('task-conv-1', '__task__', 'Investigate flaky CI timeout');

  (host as any).recordHarnessEventInLedger = (payload: Record<string, any>) => {
    if (typeof payload.sessionId !== 'string') return;
    recordHarnessEvent(ensureConversation(payload.sessionId), payload, host.state.nowSec);
  };

  host.registerHandler('harness_inventory', async () => inventory);
  host.registerHandler('harness_models', async (args) => {
    const harnessId = String(args.harness_id ?? 'codex');
    return { op: 'models.list', harnessId, models: inventory.items.find(item => item.harnessId === harnessId)?.models ?? [] };
  });
  host.registerHandler('harness_set_enabled', async (args) => {
    const item = inventory.items.find((i) => i.harnessId === args.harness_id);
    if (item) item.enabled = Boolean(args.enabled);
    return inventory;
  });
  host.registerHandler('harness_set_executable_path', async (args) => {
    const target = inventory.items.find((i) => i.harnessId === args.harness_id)?.configuration.find((t) => t.id === args.target_id);
    if (target) target.detail = String(args.executable_path ?? '');
    return inventory;
  });
  host.registerHandler('harness_set_api_key', async () => inventory);
  host.registerHandler('harness_open_configuration', async () => undefined);
  host.registerHandler('harness_start_sign_in', async () => undefined);
  host.registerHandler('harness_install_agent', async () => undefined);
  host.registerHandler('harness_verify_connection', async (args) => {
    const harnessId = String(args.harness_id ?? 'codex');
    const item = inventory.items.find((i) => i.harnessId === harnessId);
    if (item && args.enable_on_success) item.enabled = true;
    return {
      check: {
        harnessId,
        status: 'ready',
        ok: true,
        headline: 'Connected and ready',
        message: `${item?.displayName ?? harnessId} answered a live test request and is ready to handle coding tasks.`,
        modelUsed: item?.models?.[0]?.displayName,
        latencyMs: 380,
        checkedAtMs: Date.now(),
      },
      inventory,
    };
  });

  host.registerHandler('harness_session_create', async (args) => {
    const threadId = String(args.thread_id ?? 'wt-main'), harnessId = String(args.harness_id ?? 'codex');
    const modelId = (args.model_id ?? 'gpt-5.2-codex') as string | null, convId = `conv-${convSeq++}`;
    const conv = ensureConversation(convId, threadId, 'New Chat', false);
    conv.binding.harnessId = harnessId;
    if (modelId) conv.binding.selectedModelId = modelId;
    if (threadId === '__task__') {
      host.state.tasks.unshift({
        conversationId: convId, scopeId: 'e2e-task-scope', title: 'New Task',
        harnessDisplayName: 'Codex', modelDisplayName: 'GPT-5.2 Codex', state: 'idle', updatedAt: host.state.nowSec, archivedAt: null,
      });
    }
    return buildSessionReadyResult(convId, threadId, harnessId, modelId);
  });

  host.registerHandler('harness_session_resume', async (args) => {
    const conv = ensureConversation(String(args.conversation_id ?? 'conv-main'));
    return buildSessionReadyResult(conv.binding.id, conv.binding.threadId, conv.binding.harnessId, conv.binding.selectedModelId);
  });

  host.registerHandler('harness_session_send', async (args) => {
    const convId = String(args.conversation_id ?? 'conv-main'), text = String(args.display_text ?? args.text ?? '');
    const conv = ensureConversation(convId);
    const { turnId } = beginTurn(conv, text, host.state.nowSec);
    const task = host.state.tasks.find((t) => t.conversationId === convId);
    if (task && task.title === 'New Task' && text.trim()) task.title = text.trim().slice(0, 60);
    scheduleAssistantStream(host, conv, turnId, text);
    return { op: 'acknowledged', sessionId: convId };
  });

  for (const cmd of ['harness_session_interrupt', 'harness_session_close', 'harness_session_respond']) {
    host.registerHandler(cmd, async (args) => ({ op: 'acknowledged', sessionId: String(args.conversation_id ?? 'conv-main') }));
  }
  host.registerHandler('harness_session_steer', async () => ({ delivered: false, reason: 'unsupported' }));
  host.registerHandler('harness_session_invoke_command', async (args) => {
    const convId = String(args.conversation_id ?? 'conv-main'), conv = ensureConversation(convId);
    const seq = ++conv.binding.lastSequence;
    conv.items.push({
      id: `${convId}-cmd-${seq}`, sequence: seq, source: 'harness', kind: 'assistant_message', turnId: null, parentItemId: null,
      textContent: `Executed command ${String(args.command_slash ?? '/review')}`, payloadJson: null, contentSha256: null,
      createdAt: host.state.nowSec, contentBlocks: [], contentBlocksTruncated: false,
    });
    return { op: 'acknowledged', sessionId: convId };
  });

  const toListItems = (threadId: string) =>
    [...conversations.values()].filter((c) => c.binding.threadId === threadId).map((c) => ({
      conversationId: c.binding.id, title: c.binding.title, agentId: c.binding.harnessId, agentDisplayName: 'Codex',
      modelId: c.binding.selectedModelId, modelDisplayName: 'GPT-5.2 Codex', activity: 'idle' as const, updatedAt: c.binding.updatedAt, isActive: true,
    }));

  host.registerHandler('harness_thread_conversation_page', async (args) => ({ items: toListItems(String(args.thread_id ?? 'wt-main')), nextCursor: null }));
  host.registerHandler('harness_thread_current_conversations', async (args) => toListItems(String(args.thread_id ?? 'wt-main')));
  host.registerHandler('harness_voice_task_digest', async () => ({ tasks: [], aboutMatched: true }));
  host.registerHandler('harness_thread_restore', async (args) => {
    const threadId = String(args.thread_id ?? 'wt-main');
    const found = [...conversations.values()].find((c) => c.binding.threadId === threadId) ?? ensureConversation('conv-main', threadId);
    return { conversation: openWindow(found) };
  });
  host.registerHandler('harness_conversation_open', async (args) => openWindow(ensureConversation(String(args.conversation_id ?? 'conv-main'))));
  host.registerHandler('harness_conversation_snapshot', async (args) => snapshotWindow(ensureConversation(String(args.conversation_id ?? 'conv-main')), args));
  host.registerHandler('harness_conversation_rename', async (args) => {
    const conv = ensureConversation(String(args.conversation_id ?? 'conv-main'));
    conv.binding.title = String(args.title ?? conv.binding.title);
  });
  host.registerHandler('harness_item_content_blocks', async () => ({ blocks: [], nextOrdinal: null, hasMore: false }));
  host.registerHandler('harness_item_artifacts', async () => []);
  host.registerHandler('harness_artifact_read_range', async () => ({ content: 'artifact output', offset: 0, totalBytes: 15, eof: true }));
  host.registerHandler('harness_artifact_save_copy', async () => true);
  host.registerHandler('harness_artifact_open_local', async () => undefined);
  host.registerHandler('harness_transcript_integrity', async () => ({ valid: true, issues: [] }));

  host.registerHandler('document_harness_session_create', async (args) =>
    buildSessionReadyResult(`doc_${Date.now()}`, String(args.thread_id ?? 'wt-main'), String(args.harness_id ?? 'codex'), (args.model_id ?? 'gpt-5.2-codex') as string | null),
  );
  host.registerHandler('document_harness_session_send', async (args) => {
    const thread = host.state.workspace.threads.find((t) => t.id === args.thread_id) ?? host.state.workspace.threads[0];
    const current = host.state.workspace.files.get(`${thread?.worktreePath ?? '/workspace/.exec-threads/repo-1/wt-main'}/README.md`);
    if (current) { current.content = `${current.content}\n## Agent Update\n\n${String(args.text ?? '')}\n`; current.modifiedAt += 1000; }
    return { op: 'acknowledged', sessionId: String(args.session_id ?? 'doc_1') };
  });
  for (const cmd of ['document_harness_session_respond', 'document_harness_session_close']) {
    host.registerHandler(cmd, async (args) => ({ op: 'acknowledged', sessionId: String(args.session_id ?? 'doc_1') }));
  }

  const personalBots = new Map<string, FixtureBotIdentity>();
  const ensureBot = (convId: string) => {
    const existing = personalBots.get(convId);
    if (existing) return existing;
    const task = host.state.tasks.find((t) => t.conversationId === convId && (t as { purpose?: string }).purpose === 'personal');
    if (!task) return null;
    const seeded = {
      conversationId: convId, scopeId: task.scopeId, title: task.title, description: '',
      appearance: (task as { appearance?: { preset: string; isDefault: boolean } }).appearance ?? { preset: 'teal', isDefault: true },
      harnessId: 'codex', modelId: 'gpt-5.2-codex',
    };
    personalBots.set(convId, seeded);
    return seeded;
  };
  registerBotEngineHandler(host, personalBots, ensureBot, ensureConversation);
  host.registerHandler('harness_personal_bot_create', async (args) => {
    const convId = String(args.conversation_id ?? `bot-${Date.now()}`);
    const preset = typeof args.appearance === 'string' && args.appearance ? args.appearance : 'teal';
    const existing = personalBots.get(convId);
    const identity = existing ?? {
      conversationId: convId, scopeId: convId,
      title: String(args.title ?? 'Untitled bot').trim() || 'Untitled bot',
      description: String(args.description ?? ''),
      appearance: { preset, isDefault: false },
      harnessId: String(args.harness_id ?? 'codex'),
      modelId: typeof args.model_id === 'string' ? args.model_id : null,
    };
    personalBots.set(convId, identity);
    if (!host.state.tasks.some((t) => t.conversationId === convId)) {
      host.state.tasks.unshift({
        conversationId: convId, scopeId: identity.scopeId, title: identity.title,
        harnessDisplayName: identity.harnessId, modelDisplayName: identity.modelId ?? 'Default',
        state: 'idle', updatedAt: host.state.nowSec, archivedAt: null,
        ...({ purpose: 'personal', appearance: identity.appearance } as object),
      });
    }
    const { binding } = ensureConversation(convId, identity.scopeId, identity.title, false);
    if (!existing) {
      binding.harnessId = identity.harnessId;
      binding.selectedModelId = identity.modelId;
    }
    registerEmptyPersonalChat(host, identity.scopeId);
    return { ok: true, identity };
  });
  host.registerHandler('harness_personal_identity_get', async (args) => {
    const convId = String(args.conversation_id ?? '');
    const identity = ensureBot(convId);
    if (!identity) return { ok: false, code: 'unavailable' };
    const task = host.state.tasks.find((t) => t.conversationId === convId);
    if (task?.archivedAt) return { ok: false, code: 'read_only', identity };
    return { ok: true, identity };
  });
  host.registerHandler('harness_personal_identity_update', async (args) => {
    const convId = String(args.conversation_id ?? '');
    const current = ensureBot(convId);
    if (!current) return { ok: false, code: 'unavailable' };
    const task = host.state.tasks.find((t) => t.conversationId === convId);
    if (task?.archivedAt) return { ok: false, code: 'read_only' };
    const patch = (typeof args.patch === 'object' && args.patch !== null ? args.patch : {}) as Record<string, unknown>;
    const next = {
      ...current,
      ...(typeof patch.title === 'string' && patch.title.trim() ? { title: patch.title.trim() } : {}),
      ...(typeof patch.description === 'string' ? { description: patch.description } : {}),
      ...(patch.appearance === null ? { appearance: { preset: 'teal', isDefault: true } }
        : typeof patch.appearance === 'string' ? { appearance: { preset: patch.appearance, isDefault: false } } : {}),
    };
    personalBots.set(convId, next);
    if (task) Object.assign(task, { title: next.title, appearance: next.appearance });
    return { ok: true, identity: next };
  });
  host.registerHandler('harness_personal_destination_page', async (args) => {
    const rawQuery = typeof args.query === 'string' ? args.query.trim().toLowerCase() : '';
    const exact = args.match === 'exact';
    const limit = typeof args.limit === 'number' && args.limit > 0 ? Math.min(args.limit, 50) : 16;
    const activeIds = host.state.tasks
      .filter((t) => !t.archivedAt && (t as { purpose?: string }).purpose === 'personal')
      .map((t) => t.conversationId);
    const all = activeIds.map((id) => ensureBot(id)).filter((item): item is NonNullable<typeof item> => item !== null)
      .filter((item) => !rawQuery || (exact ? item.title.toLowerCase() === rawQuery : item.title.toLowerCase().startsWith(rawQuery)));
    return { items: all.slice(0, limit), nextCursor: all.length > limit ? String(limit) : null };
  });
  host.registerHandler('load_tasks', async (args) => ({
    scopeId: 'e2e-task-scope', tasks: host.state.tasks.filter((t) => Boolean(t.archivedAt) === Boolean(args.archived)), nextCursor: null,
  }));
  host.registerHandler('archive_task_conversation', async (args) => {
    const convId = String(args.conversation_id ?? '');
    const task = host.state.tasks.find((t) => t.conversationId === convId);
    if (task) task.archivedAt = host.state.nowSec;
    return { conversationId: convId };
  });
  registerAgentSessionHandlers(host);
}
