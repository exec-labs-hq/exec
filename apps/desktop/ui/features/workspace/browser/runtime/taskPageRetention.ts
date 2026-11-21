import { browserRelease } from '../../../../platform/tauri/browser.js';
import { currentNativePageClaim, isNativePageUnowned } from './nativePageOwner.js';

/**
 * A Personal Task keeps its Browser pages alive across panel hide and resource switches, so a
 * page's in-page state survives. That is bounded: at most this many pages are retained, matching
 * the Task panel's soft cap. Past it, the oldest page no pane is showing is released.
 */
export const TASK_BROWSER_PAGE_CAP = 30;

/** Oldest first. Holds labels only, never a URL or an owner. */
const retained: string[] = [];
const taskOwners = new Set<(label: string) => boolean>();

/** Register a Task panel that holds browser tabs, so returning popouts are never closed as orphans. */
export function registerTaskBrowserOwner(owns: (label: string) => boolean): () => void {
  taskOwners.add(owns);
  return () => { taskOwners.delete(owns); };
}

/** Whether `label` belongs to a Task panel or its retained page pool. */
export function isTaskBrowserLabel(label: string): boolean {
  if (retained.includes(label)) return true;
  for (const owns of taskOwners) if (owns(label)) return true;
  return false;
}

/**
 * Teardown fence. Every release takes the next generation and stamps its labels with it. A page
 * creation remembers the generation it started at, so one that was still pending when its Task was
 * released is recognised as stale when it finishes. Labels only, oldest dropped past the bound:
 * a creation is short lived, and a fresh person reopen always gets a new label.
 */
const MAX_RETIRED_LABELS = 128;
const retiredAt = new Map<string, number>();
let generation = 0;

/** The generation to remember when a creation starts. */
export function taskTeardownGeneration(): number {
  return generation;
}

/** Whether `label`'s Task was released after a creation started at `startedAt`. */
export function isTaskCreationRetired(label: string, startedAt: number): boolean {
  return (retiredAt.get(label) ?? 0) > startedAt;
}

export function retainedTaskBrowserPageCount(): number {
  return retained.length;
}

/** The labels currently retained, oldest first. A Task host may release exactly these. */
export function retainedTaskBrowserLabels(): string[] {
  return [...retained];
}

export function retiredTaskBrowserLabelCount(): number {
  return retiredAt.size;
}

/** Release a page native created after its Task was released. Not recorded anywhere. */
export function releaseOrphanTaskPage(label: string): void {
  release(label);
}

function release(label: string): void {
  void browserRelease(label).catch((error: unknown) => {
    console.error('[browser] failed to release a Task page; native cleanup will retry:', error);
  });
}

/** Record that `label` is a retained Task page, most recently used. Enforces the cap. */
export function noteTaskBrowserPage(label: string): void {
  const known = retained.indexOf(label);
  if (known >= 0) retained.splice(known, 1);
  retained.push(label);
  while (retained.length > TASK_BROWSER_PAGE_CAP) {
    const victim = retained.findIndex((candidate) => candidate !== label && isNativePageUnowned(candidate));
    if (victim < 0) return;
    const [oldest] = retained.splice(victim, 1);
    if (oldest) release(oldest);
  }
}

/** Stamp `label` as released and forget it. Retires creations that started before now. */
function retire(label: string): void {
  retiredAt.delete(label);
  retiredAt.set(label, generation);
  while (retiredAt.size > MAX_RETIRED_LABELS) {
    const oldest = retiredAt.keys().next().value;
    if (oldest === undefined) break;
    retiredAt.delete(oldest);
  }
  const known = retained.indexOf(label);
  if (known >= 0) retained.splice(known, 1);
}

/**
 * Release retained pages when their Task host is torn down or closed. This is the only place a
 * retained page goes away on purpose. It does not need the pages to be mounted. It retires any
 * creation still pending for these labels, so a page created after this call is released too and
 * is never recorded. Creations that start after this call are unaffected.
 *
 * The native release is deferred one task, and runs only if the pane that owned the label when
 * this was called still owns it, or nobody does. A pane that claims the label first (the host
 * cleans up and a new pane mounts in the same commit) keeps its page. Call it from the host's
 * cleanup, so the old panes' own cleanup has already queued its hide.
 */
export function releaseTaskBrowserPages(labels: readonly string[]): void {
  generation += 1;
  for (const label of labels) {
    retire(label);
    const captured = currentNativePageClaim(label);
    setTimeout(() => {
      const now = currentNativePageClaim(label);
      if (now === undefined || now === captured) release(label);
    }, 0);
  }
}

/**
 * Release pages of a stale native admission: an answer that arrived after its tab was dropped. No
 * pane ever claimed it, so only labels nobody owns are released and stamped. A label a pane has
 * since claimed belongs to that pane and is left alone, and is not retired. Immediate.
 */
export function releaseTaskBrowserAdmissions(labels: readonly string[]): void {
  const unclaimed = labels.filter((label) => isNativePageUnowned(label));
  if (unclaimed.length === 0) return;
  generation += 1;
  for (const label of unclaimed) {
    retire(label);
    release(label);
  }
}
