/**
 * Protect canonical plan tasks from document editing.
 *
 * A canonical task has the durable `exec:task` id that the coding agent and
 * progress ingest use to settle its status. Letting a person edit that source
 * in a workspace document would create a second task writer, so only an explicitly
 * annotated harness update may change one.
 */
import {
  Annotation,
  EditorState,
  Transaction,
  type ChangeSpec,
  type Extension,
  type Text,
} from '@codemirror/state';

/** Marks a trusted harness-originated document update. */
export const allowHarnessChecklistChange = Annotation.define<boolean>();

const CANONICAL_TASK_LINE = /^\s*[-*+]\s*\[[ xX]\]\s+.*<!--\s*exec:task=[A-Za-z0-9._-]+\s*-->\s*$/;

function canonicalTaskLinesNearChange(document: Text, from: number, to: number): string[] {
  const start = Math.max(1, document.lineAt(Math.min(from, document.length)).number - 1);
  const end = Math.min(document.lines, document.lineAt(Math.min(to, document.length)).number + 1);
  const tasks: string[] = [];
  for (let line = start; line <= end; line += 1) {
    const text = document.line(line).text;
    if (CANONICAL_TASK_LINE.test(text)) tasks.push(text);
  }
  return tasks;
}

function sameLines(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((line, index) => line === right[index]);
}

/**
 * Return only the changes that leave local canonical task lines identical.
 *
 * CodeMirror exposes every changed range directly, so a normal prose keystroke
 * never stringifies or scans the entire plan. Safe ranges survive a mixed
 * multi-cursor edit while only a protected task-line mutation is refused.
 */
function safeChanges(transaction: Transaction): ChangeSpec[] | null {
  const safe: ChangeSpec[] = [];
  let blocked = false;
  transaction.changes.iterChanges((fromA, toA, fromB, toB, inserted) => {
    const before = canonicalTaskLinesNearChange(transaction.startState.doc, fromA, toA);
    const after = canonicalTaskLinesNearChange(transaction.newDoc, fromB, toB);
    if (!sameLines(before, after)) {
      blocked = true;
      return;
    }
    safe.push({ from: fromA, to: toA, insert: inserted });
  });
  return blocked ? safe : null;
}

/**
 * Refuse only human task-line mutations while preserving ordinary prose edits.
 *
 * Harness writes are explicitly annotated and excluded from person-controlled
 * history. That keeps the checklist harness-owned even when a person presses
 * Undo, and avoids consuming an undo entry whose protected bytes were refused.
 */
export function protectHarnessChecklist(onBlocked?: () => void): Extension {
  return EditorState.transactionFilter.of((transaction) => {
    if (!transaction.docChanged || transaction.annotation(allowHarnessChecklistChange)) return transaction;
    const safe = safeChanges(transaction);
    if (safe === null) return transaction;
    onBlocked?.();
    return safe.length === 0 ? [] : { changes: safe };
  });
}

/** Every harness write stays out of the person's undo/redo history. */
export const harnessChecklistAnnotations = [
  allowHarnessChecklistChange.of(true),
  Transaction.addToHistory.of(false),
] as const;
