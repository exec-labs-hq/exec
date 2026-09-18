/**
 * Codex multi-agent v2 child-thread detection and task projection.
 *
 * A foreign thread is a child only after one of Codex's two documented signals
 * says so. Guessing from an unfamiliar thread id risks consuming root traffic
 * and leaving the parent turn open forever.
 */

import type { HarnessRuntimeEventDraft } from '../../runtimeEvent.js';
import type { JsonObject } from '../../transport/jsonRpc.js';

const MAX_TASK_ID_LENGTH = 256;
const MAX_TASK_LABEL_LENGTH = 120;
/**
 * Keep the in-memory child registry aligned with the bounded native snapshot.
 * A new child may replace only a terminal task; working, waiting, and idle
 * tasks are never evicted to make room for another child.
 */
const MAX_SUBAGENT_TASKS_PER_CONVERSATION = 64;
const MAX_SUPPRESSED_SUBAGENT_TASKS = 64;

export interface CodexSubagentTask {
  readonly taskId: string;
  readonly spawnTurnId: string | undefined;
  label: string;
  role: string | undefined;
  terminal: boolean;
}

export interface CodexSubagentTasks {
  readonly children: Map<string, CodexSubagentTask>;
  /** Bounded tombstones keep refused or evicted child traffic out of the parent timeline. */
  readonly suppressed: Set<string>;
}

export type CodexSubagentNotification =
  | { readonly kind: 'task'; readonly task: HarnessRuntimeEventDraft }
  | { readonly kind: 'drop' }
  | { readonly kind: 'parent' };

export function createCodexSubagentTasks(): CodexSubagentTasks {
  return { children: new Map(), suppressed: new Set() };
}

/** Registers only a child that has Codex's explicit `subAgent.thread_spawn` source. */
export function registerThreadSpawn(
  tasks: CodexSubagentTasks,
  rootThreadId: string | null,
  params: JsonObject,
  spawnTurnId: string | null,
): HarnessRuntimeEventDraft | null {
  const thread = record(params.thread);
  const taskId = identifier(thread?.id);
  const source = record(thread?.source);
  const subAgent = record(source?.subAgent);
  const spawn = record(subAgent?.thread_spawn);
  const parentThreadId = identifier(spawn?.parent_thread_id);
  if (!thread || !spawn || !taskId || taskId === rootThreadId || taskId === parentThreadId) return null;

  return register(tasks, taskId, {
    label: displayText(spawn.agent_nickname) ?? displayText(spawn.agent_role) ?? 'Sub-agent',
    role: displayText(spawn.agent_role),
    spawnTurnId: spawnTurnId ?? undefined,
  });
}

/** Registers a child named by Codex's parent-side `subAgentActivity` item. */
export function registerSubagentActivity(
  tasks: CodexSubagentTasks,
  rootThreadId: string | null,
  params: JsonObject,
  spawnTurnId: string | null,
): HarnessRuntimeEventDraft | null {
  const item = record(params.item);
  if (item?.type !== 'subAgentActivity') return null;
  const taskId = identifier(item.agentThreadId);
  const agentPath = displayText(item.agentPath);
  const parentThreadId = identifier(params.threadId);
  if (
    !taskId
    || taskId === rootThreadId
    || taskId === parentThreadId
    || isRootAgentPath(agentPath)
  ) return null;

  return register(tasks, taskId, {
    label: leaf(agentPath) ?? 'Sub-agent',
    role: undefined,
    spawnTurnId: spawnTurnId ?? undefined,
  });
}

/**
 * Routes traffic for a previously registered child to the canonical task
 * projection. The root check intentionally happens before the registry lookup.
 */
export function routeSubagentNotification(
  tasks: CodexSubagentTasks,
  rootThreadId: string | null,
  method: string,
  params: JsonObject,
): CodexSubagentNotification {
  const threadId = notificationThreadId(method, params);
  if (!threadId || threadId === rootThreadId) return { kind: 'parent' };
  if (tasks.suppressed.has(threadId)) return { kind: 'drop' };
  const child = tasks.children.get(threadId);
  if (!child) return { kind: 'parent' };
  if (child.terminal) return { kind: 'drop' };
  if (child.spawnTurnId === undefined) {
    if (method === 'thread/closed' || (method === 'error' && params.willRetry !== true)) {
      child.terminal = true;
    }
    // A child first announced outside an Exec turn has no durable parent anchor.
    // Its association is immutable, so a later parent turn must not backfill it.
    return { kind: 'drop' };
  }

  switch (method) {
    case 'turn/started':
      return taskNotification(child, 'task.updated', 'working');
    case 'turn/completed':
      return taskNotification(child, 'task.updated', childTurnStatus(params));
    case 'thread/status/changed':
      return taskNotification(child, 'task.updated', childStatus(params));
    case 'item/started':
    case 'item/completed': {
      const item = record(params.item);
      return taskNotification(child, 'task.progress', 'working', displayText(item?.type));
    }
    case 'thread/closed':
      child.terminal = true;
      return taskNotification(child, 'task.completed', 'completed');
    case 'error':
      if (params.willRetry === true) return taskNotification(child, 'task.updated', 'working');
      child.terminal = true;
      return taskNotification(child, 'task.completed', 'failed');
    case 'item/agentMessage/delta':
    case 'item/reasoning/textDelta':
    case 'item/reasoning/summaryTextDelta':
    case 'item/commandExecution/outputDelta':
    case 'item/fileChange/outputDelta':
      // Child text and tool output are deliberately not copied into the parent
      // transcript. The surrounding item lifecycle still gives the task card
      // a content-free progress signal.
      return { kind: 'drop' };
    default: {
      // Future child notifications remain observable as task progress rather
      // than being routed through the parent timeline or silently ignored.
      const task = taskEvent(child, 'task.progress', 'working');
      return task
        ? { kind: 'task', task: { ...task, raw: { source: 'vendor_notification', method } } }
        : { kind: 'drop' };
    }
  }
}

export function hasLiveSubagentTask(tasks: CodexSubagentTasks): boolean {
  return [...tasks.children.values()].some((child) => !child.terminal);
}

function register(
  tasks: CodexSubagentTasks,
  taskId: string,
  incoming: Pick<CodexSubagentTask, 'label' | 'role' | 'spawnTurnId'>,
): HarnessRuntimeEventDraft | null {
  const existing = tasks.children.get(taskId);
  if (tasks.suppressed.has(taskId)) return null;
  if (!existing) {
    if (tasks.children.size >= MAX_SUBAGENT_TASKS_PER_CONVERSATION) {
      const terminalTask = [...tasks.children.values()].find((task) => task.terminal);
      if (!terminalTask) {
        suppress(tasks, taskId);
        return null;
      }
      tasks.children.delete(terminalTask.taskId);
      suppress(tasks, terminalTask.taskId);
    }
    const child: CodexSubagentTask = { ...incoming, taskId, terminal: false };
    tasks.children.set(taskId, child);
    return taskEvent(child, 'task.started', 'working');
  }
  if (existing.terminal) return null;
  existing.label = existing.label === 'Sub-agent' ? incoming.label : existing.label;
  existing.role ??= incoming.role;
  return taskEvent(existing, 'task.updated', existing.terminal ? 'completed' : 'working');
}

function suppress(tasks: CodexSubagentTasks, taskId: string): void {
  tasks.suppressed.delete(taskId);
  tasks.suppressed.add(taskId);
  while (tasks.suppressed.size > MAX_SUPPRESSED_SUBAGENT_TASKS) {
    const oldest = tasks.suppressed.values().next().value;
    if (oldest === undefined) return;
    tasks.suppressed.delete(oldest);
  }
}

function taskNotification(
  task: CodexSubagentTask,
  type: Extract<HarnessRuntimeEventDraft['type'], `task.${string}`>,
  taskStatus: 'working' | 'waiting' | 'idle' | 'completed' | 'failed' | 'interrupted',
  semanticType?: string,
): CodexSubagentNotification {
  const event = taskEvent(task, type, taskStatus, semanticType);
  return event ? { kind: 'task', task: event } : { kind: 'drop' };
}

function taskEvent(
  task: CodexSubagentTask,
  type: Extract<HarnessRuntimeEventDraft['type'], `task.${string}`>,
  taskStatus: 'working' | 'waiting' | 'idle' | 'completed' | 'failed' | 'interrupted',
  semanticType?: string,
): HarnessRuntimeEventDraft | null {
  if (task.spawnTurnId === undefined) return null;
  return {
    type,
    payload: {
      taskId: task.taskId,
      spawnTurnId: task.spawnTurnId,
      taskLabel: task.label,
      ...(task.role === undefined ? {} : { taskRole: task.role }),
      taskStatus,
      ...(semanticType === undefined ? {} : { semanticType }),
    },
  };
}

function notificationThreadId(method: string, params: JsonObject): string | null {
  if (method === 'thread/started') return identifier(record(params.thread)?.id);
  return identifier(params.threadId);
}

function childTurnStatus(params: JsonObject): 'idle' | 'failed' | 'interrupted' {
  const status = record(params.turn)?.status;
  if (status === 'failed') return 'failed';
  if (status === 'interrupted' || status === 'cancelled') return 'interrupted';
  return 'idle';
}

function childStatus(params: JsonObject): 'working' | 'waiting' | 'idle' {
  const value = params.status;
  if (value === 'idle') return 'idle';
  const status = record(value);
  if (status?.type === 'idle') return 'idle';
  if (status?.type === 'active' && Array.isArray(status.activeFlags)) {
    const waiting = status.activeFlags.some((flag) => flag === 'waitingOnApproval' || flag === 'waitingOnUserInput');
    return waiting ? 'waiting' : 'working';
  }
  return 'working';
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function identifier(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_TASK_ID_LENGTH) return null;
  return /^[A-Za-z0-9][A-Za-z0-9._:-]*$/u.test(value) ? value : null;
}

function displayText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const compact = [...value]
    .map((character) => isControlCharacter(character) ? ' ' : character)
    .join('')
    .replace(/\s+/gu, ' ')
    .trim();
  return compact.length === 0 ? undefined : [...compact].slice(0, MAX_TASK_LABEL_LENGTH).join('');
}

function isControlCharacter(character: string): boolean {
  const codePoint = character.codePointAt(0);
  return codePoint !== undefined && (codePoint < 32 || codePoint === 127);
}

function leaf(path: string | undefined): string | undefined {
  return path?.split('/').filter(Boolean).at(-1);
}

function isRootAgentPath(path: string | undefined): boolean {
  if (path === undefined) return false;
  const segments = path.split('/').filter(Boolean);
  return segments.length === 0 || (segments.length === 1 && segments[0] === 'root');
}
