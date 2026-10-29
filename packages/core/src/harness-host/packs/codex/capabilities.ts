/**
 * What Codex can do, and how its vocabulary maps onto Exec's UI events.
 *
 * Feature: `planning/features/2026-07-30-harness-host.md` (T4).
 *
 * Two responsibilities, both deliberately data rather than logic so they can be
 * read and reviewed without tracing code:
 *
 * 1. The capability declaration the renderer builds its controls from.
 * 2. The mapping from a Codex thread item to an Exec activity row.
 *
 * The mapping rule that matters: **the label is Codex's own words.** Exec does not
 * translate `commandExecution` into some house style, and it does not translate
 * one harness's tool name into another's. A user reading the activity feed should
 * recognise what their agent told them.
 */

import type { HarnessCapabilities } from '../../protocol.js';
import { CODEX_ITEM_TYPE, type CodexThreadItem } from './protocol.js';

/**
 * Codex's declared capabilities.
 *
 * | Field | Value | Why |
 * |---|---|---|
 * | `authentication` | `both` | ChatGPT sign-in or an API key, both owned by the Codex CLI. |
 * | `modelSelection` | `new_session` | `thread/start` and `turn/start` both take a model, but Exec fixes it at binding time so a conversation's provenance stays stable. |
 * | `commandDiscovery` | `none` | Codex exposes slash commands in its own TUI, not through the app-server. Declaring `static` and shipping a hard-coded list would be inventing a capability. |
 * | `approvals` | `native_interactive` | Real blocking server requests with real decisions. |
 * | `persistentSessions` | `true` | `thread/resume` takes a thread id. |
 * | `interrupt` | `true` | `turn/interrupt` takes a thread and turn id. |
 * | `questions` | `false` | `item/tool/requestUserInput` exists but is marked experimental; T4 does not claim it. |
 * | `pluginsOrExtensions` | `true` | MCP servers and plugins are configured in `~/.codex`. |
 * | `nativeReconciliation` | `session_file` | Rollout logs in `~/.codex/sessions` are read by thread id to replay lost turn output idempotently. |
 */
export const CODEX_CAPABILITIES: HarnessCapabilities = {
  authentication: 'both',
  modelSelection: 'new_session',
  commandDiscovery: 'none',
  executableCommands: false,
  approvals: 'native_interactive',
  persistentSessions: true,
  interrupt: true,
  questions: false,
  pluginsOrExtensions: true,
  terminalAssistantContract: 'required',
  nativeReconciliation: 'session_file',
  midTurnInput: 'steer',
};

/** One activity row derived from a Codex thread item. */
export interface MappedActivity {
  readonly label: string;
  readonly detail?: string;
}

/** Longest activity detail Exec keeps. Full output belongs in an artifact. */
const DETAIL_MAX_CHARS = 400;

/**
 * Describe a Codex thread item as an activity row, or return `null` when it is
 * not activity.
 *
 * `null` is meaningful: `agentMessage` is visible assistant text and reaches the
 * transcript through message events instead, and `reasoning` is Codex's
 * thinking, which Exec shows apart from the answer and never as work performed.
 */
export function mapItemToActivity(item: CodexThreadItem): MappedActivity | null {
  switch (item.type) {
    case CODEX_ITEM_TYPE.agentMessage:
    case CODEX_ITEM_TYPE.userMessage:
    case CODEX_ITEM_TYPE.reasoning:
      return null;

    case CODEX_ITEM_TYPE.commandExecution: {
      const command = formatCommand(item.command);
      const exit = item.exitCode;
      return {
        label: command ? `Ran ${command}` : 'Ran a command',
        detail: typeof exit === 'number' && exit !== 0 ? `exit ${exit}` : undefined,
      };
    }

    case CODEX_ITEM_TYPE.fileChange:
      return { label: 'Edited files', detail: describeChangeCount(item.changes) };

    case CODEX_ITEM_TYPE.mcpToolCall:
      return {
        label: item.tool ? `Called ${item.tool}` : 'Called a tool',
        detail: item.server ? `via ${item.server}` : undefined,
      };

    case CODEX_ITEM_TYPE.dynamicToolCall:
      return { label: item.tool ? `Called ${item.tool}` : 'Called a tool' };

    case CODEX_ITEM_TYPE.webSearch:
      return { label: 'Searched the web', detail: clip(item.query) };

    case CODEX_ITEM_TYPE.imageView:
      return { label: 'Viewed an image', detail: clip(item.path) };

    case CODEX_ITEM_TYPE.plan:
      return { label: 'Updated its plan', detail: clip(item.text) };

    case CODEX_ITEM_TYPE.contextCompaction:
      return { label: 'Compacted its context' };

    case CODEX_ITEM_TYPE.sleep:
      return { label: describeSleep(item.durationMs) };

    default:
      // A new item type from a newer Codex. If it names a tool it is a tool
      // call (a native sub-agent spawn is the live example), so read it like
      // one rather than as an opaque "performed ...". Naming it plainly is more
      // honest than dropping it or pretending to understand it.
      return item.tool
        ? { label: `Called ${item.tool}` }
        : { label: `Performed ${humanise(item.type)}` };
  }
}

/**
 * Map a Codex item status onto the activity status Exec renders.
 *
 * An unknown status reads as `started` rather than `succeeded`: claiming success
 * Codex never reported would be the worse error.
 */
export function mapItemStatus(
  status: string | undefined,
  completed: boolean,
): 'started' | 'succeeded' | 'failed' | 'cancelled' {
  switch (status) {
    case 'completed':
    case 'success':
      return 'succeeded';
    case 'failed':
    case 'error':
      return 'failed';
    case 'cancelled':
    case 'canceled':
      return 'cancelled';
    case 'inProgress':
    case 'in_progress':
      return 'started';
    default:
      return completed ? 'succeeded' : 'started';
  }
}

/** Map `Turn.status` onto the ledger's turn terminal states. */
export function mapTurnStatus(
  status: string | undefined,
): 'completed' | 'interrupted' | 'failed' | 'cancelled' {
  switch (status) {
    case 'interrupted':
      return 'interrupted';
    case 'failed':
    case 'error':
      return 'failed';
    case 'cancelled':
    case 'canceled':
      return 'cancelled';
    default:
      return 'completed';
  }
}

function formatCommand(command: string | string[] | undefined): string | undefined {
  if (command === undefined) return undefined;
  const text = Array.isArray(command) ? command.join(' ') : command;
  return clip(text.trim() === '' ? undefined : text);
}

function describeChangeCount(changes: unknown): string | undefined {
  if (Array.isArray(changes)) {
    return `${changes.length} file${changes.length === 1 ? '' : 's'}`;
  }
  if (changes && typeof changes === 'object') {
    const count = Object.keys(changes).length;
    return `${count} file${count === 1 ? '' : 's'}`;
  }
  return undefined;
}

function clip(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  return value.length > DETAIL_MAX_CHARS ? `${value.slice(0, DETAIL_MAX_CHARS - 1)}\u2026` : value;
}

/**
 * `Slept for 45s`, or plain `Slept` when Codex gave no usable duration.
 *
 * A sleep item carries nothing else, so the label is the whole row. A missing or
 * nonsensical duration is left out rather than guessed.
 */
function describeSleep(durationMs: number | undefined): string {
  if (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 0) return 'Slept';
  if (durationMs < 1000) return `Slept for ${Math.round(durationMs)}ms`;
  const totalSeconds = Math.round(durationMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes === 0) return `Slept for ${seconds}s`;
  return seconds === 0 ? `Slept for ${minutes}m` : `Slept for ${minutes}m ${seconds}s`;
}

/** `dynamicToolCall` -> `dynamic tool call`, for an unmapped item type. */
function humanise(itemType: string): string {
  return itemType
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .toLowerCase();
}
