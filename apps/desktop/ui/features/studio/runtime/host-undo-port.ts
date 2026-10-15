import { UndoManager, type UndoEntry, type UndoPort } from '@exec-studio/scene-graph/undo';
import type { StudioHistoryState } from '../model/project-view.js';

const MAX_ROLLBACK_ENTRIES = 100_000;
const MAX_BATCH_DEPTH = 64;
interface Options {
  isLive: () => boolean;
  history: () => StudioHistoryState;
  commit: (label: string) => boolean;
  onRefused: () => void;
  onFailure: (reason: unknown) => void;
  undo: () => Promise<void>;
  redo: () => Promise<void>;
}

/** Reuses copied batch composition; completed history belongs only to native. */
export function createHostUndoPort(options: Options): UndoPort {
  const counts: number[] = [];
  // Adds to the innermost open batch's rollback count (the last element).
  const bumpBatch = (by: number) => {
    const last = counts.length - 1;
    const current = counts[last];
    if (current !== undefined) counts[last] = current + by;
  };
  let entries = 0;
  let clearing = false;
  const clearTransient = () => {
    clearing = true;
    try { temporary.clear(); }
    finally { clearing = false; }
  };
  const refuse = (entry?: UndoEntry): never => {
    entry?.inverse();
    while (temporary.isBatching) temporary.rollbackBatch();
    counts.length = 0;
    entries = 0;
    clearTransient();
    options.onRefused();
    throw new Error('Canvas editing is paused. Try again.');
  };
  const complete = (entry: UndoEntry) => {
    if (!options.isLive() || !options.commit(entry.label)) refuse(entry);
  };
  const temporary = new UndoManager({
    limit: 1,
    onChange() {
      if (clearing) return;
      const entry = temporary.peekUndo();
      // Release the copied transient entry before any admission callback.
      clearTransient();
      if (entry) complete(entry);
    },
  });
  function record(entry: UndoEntry): void {
    if (!options.isLive()) refuse(entry);
    if (!temporary.isBatching) { complete(entry); return; }
    if (entries >= MAX_ROLLBACK_ENTRIES) refuse(entry);
    bumpBatch(1);
    entries++;
    temporary.record(entry);
  }
  function prepareBatch(): void {
    if (!options.isLive() || counts.length >= MAX_BATCH_DEPTH) refuse();
    counts.push(0);
  }
  function finishBatch(rollback: boolean): void {
    const count = counts.pop();
    if (count === undefined) return;
    if (rollback || !counts.length) entries -= count;
    else bumpBatch(count);
  }
  const historyAction = (kind: 'undo' | 'redo'): string | null => {
    if (!options.isLive() || temporary.isBatching) return null;
    const history = options.history();
    const available = kind === 'undo' ? history.canUndo : history.canRedo;
    if (!available) return null;
    void options[kind]().catch(options.onFailure);
    return kind === 'undo' ? history.undoLabel : history.redoLabel;
  };
  const peek = (kind: 'undo' | 'redo', depth = 0): UndoEntry | undefined => {
    if (depth !== 0) return undefined;
    const history = options.history();
    const label = kind === 'undo' ? history.undoLabel : history.redoLabel;
    const available = kind === 'undo' ? history.canUndo : history.canRedo;
    if (!available || !label) return undefined;
    return {
      label,
      inverse: () => { historyAction('undo'); },
      forward: () => { historyAction('redo'); },
    };
  };
  const discardBatches = () => {
    temporary.discardBatches();
    counts.length = 0;
    entries = 0;
    clearTransient();
  };

  return {
    push: record,
    record,
    execute(entry) {
      if (!options.isLive()) refuse();
      entry.forward();
      record(entry);
    },
    apply(entry) { this.execute(entry); },
    beginBatch(label, coalesceKey) {
      prepareBatch();
      temporary.beginBatch(label, coalesceKey);
    },
    commitBatch() {
      finishBatch(false);
      temporary.commitBatch();
    },
    rollbackBatch() {
      finishBatch(true);
      temporary.rollbackBatch();
    },
    runBatch<T>(label: string, fn: () => T, coalesceKey?: string): T {
      prepareBatch();
      let succeeded = false;
      try {
        const result = temporary.runBatch(label, fn, coalesceKey);
        succeeded = true;
        return result;
      } finally { finishBatch(!succeeded); }
    },
    clear: discardBatches,
    discardBatches,
    undo: () => historyAction('undo'),
    redo: () => historyAction('redo'),
    peekUndo: (depth) => peek('undo', depth),
    peekRedo: (depth) => peek('redo', depth),
    get isBatching() { return temporary.isBatching; },
    get canUndo() { return options.history().canUndo; },
    get canRedo() { return options.history().canRedo; },
    get undoLabel() { return options.history().undoLabel; },
    get redoLabel() { return options.history().redoLabel; },
  };
}
