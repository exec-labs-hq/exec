import type { PlaywrightTauriHost } from './tauri-host.js';

type Message = Record<string, unknown> & { runSeq: number; messageId: string };

/** The Console's reads and writes of messages, sessions, roster pages, and budgets. */
export function registerOrchestrationSwarmHandlers(host: PlaywrightTauriHost): void {
  const { orchestration } = host.state;
  // A spec seeds agent-written messages here before it opens the Console.
  const messages = ((orchestration as unknown as { messages?: Message[] }).messages ??= []);
  const seen = new Set<string>();
  const saved = new Set<string>();
  let budgetLeft = 50;

  const emit = async (): Promise<void> => {
    const { threadId, runId } = orchestration.threadRun;
    await host.emit('exec://orchestration-message', { threadId, runId });
    await host.emit('exec://orchestration-changed', { threadId });
  };

  host.registerHandler('orchestration_messages_list', async (args) => {
    const after = Number(args.after_seq ?? 0);
    const rows = messages.filter((m) => m.runSeq > after)
      .filter((m) => !args.worker_id || m.toWorkerId === args.worker_id || m.fromWorkerId === args.worker_id)
      .filter((m) => !args.questions_only || m.kind === 'question');
    return { messages: rows, hasMore: false };
  });

  host.registerHandler('orchestration_send', async (args) => {
    const to = orchestration.threadRun.workers.find((w) => (w as { path?: string }).path === args.to);
    const runSeq = messages.length + 1;
    const message: Message = {
      messageId: `msg-${runSeq}`, runId: orchestration.threadRun.runId, runSeq, fromKind: 'user', fromWorkerId: null,
      fromPath: 'you', toWorkerId: to?.id ?? 'worker-root', toPath: String(args.to), relation: 'user', kind: args.kind,
      authority: 'directive', reMessageId: args.re_message_id ?? null, interrupt: args.interrupt === true,
      text: args.text, resolvedAtMs: null, createdAtMs: host.state.nowMs, deliveredAtMs: null, promptKind: null,
    };
    messages.push(message);
    if (args.re_message_id) {
      const asked = messages.find((m) => m.messageId === args.re_message_id);
      if (asked) asked.resolvedAtMs = host.state.nowMs;
    }
    await emit();
    return { messageId: message.messageId, runSeq, replayed: false };
  });

  host.registerHandler('orchestration_children_page', async () => ({
    children: [], digest: [], page: null, hasMore: false, omittedRosterRows: 0, budgetLeft,
  }));
  host.registerHandler('orchestration_raise_run_budget', async () => {
    budgetLeft += 100;
    await emit();
    return { runId: orchestration.threadRun.runId, itemBudget: 200 };
  });

  host.registerHandler('orchestration_save_adhoc_as_role', async (args) => {
    saved.add(String(args.worker_id));
    const worker = orchestration.threadRun.workers.find((w) => w.id === args.worker_id) as Record<string, unknown> | undefined;
    if (worker) worker.savedRoleId = `role-saved-${saved.size}`;
    await emit();
    return { id: `role-saved-${saved.size}`, builtIn: false, name: args.name ?? 'Saved role' };
  });

  host.registerHandler('orchestration_thread_session_seen', async (args) => {
    seen.add(String(args.session_id));
    await emit();
    return {};
  });

  host.registerHandler('orchestration_thread_sessions', async (args) => {
    const workers = orchestration.threadRun.workers.filter((w) => w.parentWorkerId !== null);
    const rows = workers.map((w) => {
      const failed = w.liveness === 'failed';
      const statusState = failed ? 'failed' : w.liveness === 'working' ? 'working' : 'idle';
      return {
        id: w.id, conversationId: w.conversationId, terminalSlotId: null, harnessId: w.harnessId, title: w.title,
        roleLabel: (w as { roleSource?: string }).roleSource === 'adhoc' ? 'on the fly' : w.roleName,
        isolation: (w as { isolation?: string }).isolation ?? 'shared', statusState,
        statusLabel: statusState === 'failed' ? 'Failed' : statusState === 'working' ? 'Working' : 'Idle',
        updatedAtMs: w.lastEventAtMs || w.startedAtMs || host.state.nowMs,
      };
    });
    const count = (state: string): number => rows.filter((r) => r.statusState === state).length;
    const failedUnseen = rows.filter((r) => r.statusState === 'failed' && !seen.has(r.id)).length;
    const empty = args.thread_id !== orchestration.threadRun.threadId;
    return {
      counts: empty
        ? { needsYou: 0, working: 0, waiting: 0, failedUnseen: 0, idle: 0, total: 0 }
        : { needsYou: 0, working: count('working'), waiting: 0, failedUnseen, idle: count('idle'), total: rows.length },
      sessions: empty ? [] : rows.slice(0, 8),
      activeParallelCount: count('working'),
    };
  });
}
