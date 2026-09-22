/**
 * Bounded, in-memory child registry for a single Codex session.
 *
 * This is a routing firewall only. SQLite remains the durable authority for
 * admission, restored task state, and visible task capacity.
 */

const MAX_SUBAGENT_TASKS_PER_CONVERSATION = 64;
const MAX_SUPPRESSED_SUBAGENT_TASKS = 128;
const SUPPRESSED_TASK_TTL_MS = 15 * 60 * 1_000;
const CAPACITY_DIAGNOSTIC_INTERVAL_MS = 1_000;

export interface CodexSubagentTask {
  readonly taskId: string;
  readonly spawnTurnId: string | undefined;
  label: string;
  role: string | undefined;
  terminal: boolean;
}

export interface CodexSubagentTasks {
  readonly children: Map<string, CodexSubagentTask>;
  /** Bounded tombstones keep refused or evicted traffic out of the parent timeline. */
  readonly suppressed: Map<string, number>;
  readonly now: () => number;
  lastCapacityDiagnosticAt: number | null;
  capacityDiagnosticPending: boolean;
}

export interface RegisteredSubagentTask {
  readonly task: CodexSubagentTask;
  readonly created: boolean;
}

export function createCodexSubagentTasks(now: () => number = Date.now): CodexSubagentTasks {
  return {
    children: new Map(),
    suppressed: new Map(),
    now,
    lastCapacityDiagnosticAt: null,
    capacityDiagnosticPending: false,
  };
}

/** Returns at most one capacity diagnostic per second for one Codex session. */
export function consumeSubagentCapacityDiagnostic(tasks: CodexSubagentTasks): boolean {
  const pending = tasks.capacityDiagnosticPending;
  tasks.capacityDiagnosticPending = false;
  return pending;
}

export function isSuppressedSubagentTask(tasks: CodexSubagentTasks, taskId: string): boolean {
  const expiresAt = tasks.suppressed.get(taskId);
  if (expiresAt === undefined) return false;
  if (expiresAt > tasks.now()) return true;
  tasks.suppressed.delete(taskId);
  return false;
}

export function registerSubagentTask(
  tasks: CodexSubagentTasks,
  taskId: string,
  incoming: Pick<CodexSubagentTask, 'label' | 'role' | 'spawnTurnId'>,
): RegisteredSubagentTask | null {
  const existing = tasks.children.get(taskId);
  if (isSuppressedSubagentTask(tasks, taskId)) return null;
  if (existing) {
    if (existing.terminal) return null;
    existing.label = existing.label === 'Sub-agent' ? incoming.label : existing.label;
    existing.role ??= incoming.role;
    return { task: existing, created: false };
  }

  if (tasks.children.size >= MAX_SUBAGENT_TASKS_PER_CONVERSATION) {
    const terminalTask = [...tasks.children.values()].find((task) => task.terminal);
    if (!terminalTask) {
      suppress(tasks, taskId);
      noteCapacityDrop(tasks);
      return null;
    }
    tasks.children.delete(terminalTask.taskId);
    suppress(tasks, terminalTask.taskId);
  }

  const task: CodexSubagentTask = { ...incoming, taskId, terminal: false };
  tasks.children.set(taskId, task);
  return { task, created: true };
}

function suppress(tasks: CodexSubagentTasks, taskId: string): void {
  pruneExpiredTombstones(tasks);
  tasks.suppressed.delete(taskId);
  tasks.suppressed.set(taskId, tasks.now() + SUPPRESSED_TASK_TTL_MS);
  while (tasks.suppressed.size > MAX_SUPPRESSED_SUBAGENT_TASKS) {
    const oldestTaskId = tasks.suppressed.keys().next().value;
    if (oldestTaskId === undefined) return;
    tasks.suppressed.delete(oldestTaskId);
  }
}

function pruneExpiredTombstones(tasks: CodexSubagentTasks): void {
  const now = tasks.now();
  for (const [taskId, expiresAt] of tasks.suppressed) {
    if (expiresAt <= now) tasks.suppressed.delete(taskId);
  }
}

function noteCapacityDrop(tasks: CodexSubagentTasks): void {
  const now = tasks.now();
  if (
    tasks.lastCapacityDiagnosticAt === null
    || now - tasks.lastCapacityDiagnosticAt >= CAPACITY_DIAGNOSTIC_INTERVAL_MS
  ) {
    tasks.lastCapacityDiagnosticAt = now;
    tasks.capacityDiagnosticPending = true;
  }
}
