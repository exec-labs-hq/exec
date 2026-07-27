/**
 * DEPRECATED shim — these types moved to `src/protocol/client.ts` (the client
 * seam, PLAN §3). This file exists only so older imports keep compiling with
 * zero churn; it re-exports and adds nothing. New code — and all of `src/cli`
 * — must import from `../protocol/client.js` directly.
 * Data flow: unchanged; definitions live at the protocol seam now.
 */

export {
  normalizeRecord,
  type CurrentTurn,
  type HistoryItem,
  type PermissionView,
  type SessionClient,
  type Snapshot,
  type SpokenLine,
  type ToolLine,
  type TranscriptItem,
  type TranscriptKind,
  type ExecState,
} from '../protocol/client.js';
