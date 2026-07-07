/**
 * UndoStack — records reversible filesystem mutations so `undo_last` can revert
 * them (impl guide §6 control tools; build order step 7).
 *
 * Pre-mutation state is captured by UndoHook (PreToolUse) before write_file /
 * edit_file run: the prior file content, or null if the file did not exist.
 * undo_last pops the newest entry and restores it (rewrite, or delete a created
 * file).
 */

import { readFile, writeFile, rm } from 'node:fs/promises';

export interface UndoEntry {
  /** absolute path of the mutated file. */
  path: string;
  /** prior content, or null if the file did not exist before. */
  before: string | null;
  /** short label for narration, e.g. "edit_file src/app.ts". */
  label: string;
}

export class UndoStack {
  private entries: UndoEntry[] = [];
  constructor(private max = 50) {}

  push(entry: UndoEntry): void {
    this.entries.push(entry);
    if (this.entries.length > this.max) this.entries.shift();
  }

  get depth(): number {
    return this.entries.length;
  }

  /** Revert the most recent mutation. Returns a description, or null if empty. */
  async undoLast(): Promise<string | null> {
    const entry = this.entries.pop();
    if (!entry) return null;
    if (entry.before === null) {
      await rm(entry.path, { force: true });
      return `reverted ${entry.label} (deleted created file)`;
    }
    await writeFile(entry.path, entry.before, 'utf-8');
    return `reverted ${entry.label} (restored prior content)`;
  }

  /** Capture current file content (or null if absent) for a pending mutation. */
  static async capture(path: string): Promise<string | null> {
    try {
      return await readFile(path, 'utf-8');
    } catch {
      return null;
    }
  }
}
