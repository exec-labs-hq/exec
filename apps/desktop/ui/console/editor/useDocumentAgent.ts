/**
 * Asking an agent to write the Markdown document you are looking at.
 *
 * The prompt box below a document does not open a conversation. Its only
 * deliverable is the file itself: the agent edits it in the worktree with its
 * normal tools, and the editor takes what it finds on disk afterwards. There is
 * no transcript to keep true, and no second place to look.
 *
 * The document has exactly one writer at any moment, and that is the whole
 * design:
 *
 * - before a turn, the editor's bytes are flushed to disk, because the agent
 *   reads the file and the file must be what the person is looking at;
 * - during a turn the document is locked, so a person cannot type into a buffer
 *   that is about to be replaced by what the agent wrote;
 * - after a turn the file is re-read, and the editor adopts it.
 *
 * A turn that does not complete normally leaves the document exactly as it was.
 * Stop, a failure, a question the agent asked, a timeout, and an unreadable
 * result are all the same case: put the person's bytes back.
 *
 * Two outcomes are not safe to return to normal from, and both hold the
 * document locked rather than pretending otherwise:
 *
 * - the session could not be proven closed, so the agent may still be writing;
 * - the person's bytes could not be put back, so disk holds text they never
 *   accepted.
 *
 * One turn runs at a time across the whole app. Turns are not per-document
 * because the guarantees above are about a single owner of a person's
 * attention as much as of a file: a second turn running unseen in a background
 * tab could not be stopped by anything on screen.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  closeDocumentHarnessSession,
  createDocumentHarnessSession,
  getFileMetadata,
  readWorkspaceFile,
  restoreMarkdownWorkspaceFile,
  sendDocumentHarnessText,
  writeWorkspaceFile,
} from '../../shared/ipc.js';
import { isServiceError } from '../../shared/finite-call.js';
import type { FileMetadata } from '../workspace-model.js';
import { startAgentTurn, type AgentTurnHandle, type TurnScope } from '../agent-turn.js';
import { watchDocumentWrites } from './document-writes.js';
import type { MarkdownWorkspaceTab } from '../workspace-tabs.js';

/**
 * `running` is the agent's turn, `settling` is putting the document back or
 * taking what it wrote, and `blocked` is where we stay when one of those could
 * not be completed. The document is locked in all three: only the absence of a
 * run means what is on screen and what is on disk are the same thing.
 */
export type DocumentAgentPhase = 'running' | 'settling' | 'blocked';

/** What went wrong, and therefore what the person can do about it. */
export interface DocumentAgentRecovery {
  kind: 'stop-failed' | 'restore-failed';
  message: string;
  retryLabel: string;
  onRetry: () => void;
  /**
   * Abandon the person's bytes and take what is on disk instead. Offered only
   * when the agent is known to be stopped: adopting a file another process may
   * still be writing would move the disagreement somewhere newer.
   */
  onKeepAgentText: (() => void) | null;
}

export interface DocumentAgentRun {
  tabId: string;
  /** The worktree the turn runs in, so a workspace being removed can find it. */
  threadId: string;
  phase: DocumentAgentPhase;
  /** The agent's own display name, for copy that names who is working. */
  agentLabel: string;
  /** When the turn began, so a surface can show how long it has been working. */
  startedAt: number;
  /**
   * The agent's latest step, in its own words, or null before it reports one.
   *
   * A document turn can spend minutes reading, searching, and running commands
   * before it writes anything. Without this the surface can only say that
   * something is happening, which is indistinguishable from nothing happening.
   */
  activity: string | null;
  recovery: DocumentAgentRecovery | null;
}

export interface DocumentAgentState {
  /** The live turn, or the one held in recovery. Null when nothing is running. */
  run: DocumentAgentRun | null;
  /** How the last turn ended, for the document it ended in. */
  notice: { tabId: string; message: string } | null;
  /**
   * The bytes one document had before its last completed turn, so the person
   * can put it back in one action. Superseded by the next turn, and meaningless
   * once they edit the document themselves - the surface decides that by
   * comparing, rather than this hook tracking every keystroke.
   */
  undo: { tabId: string; path: string; content: string; agentLabel: string } | null;
}

export interface DocumentAgentStart {
  tabId: string;
  instruction: string;
  harnessId: string;
  modelId: string;
  agentLabel: string;
}

export interface DocumentAgentIO {
  /** The document as it currently stands, or null once its tab is gone. */
  read: (tabId: string) => MarkdownWorkspaceTab | null;
  /** Make disk match the editor for this document. Rejects if it cannot. */
  flush: (tabId: string) => Promise<void>;
  /** Take these bytes as the document's saved, on-disk state. */
  adopt: (tabId: string, content: string, metadata: FileMetadata) => void;
  /**
   * Run one write behind every other write already admitted for this document.
   *
   * A turn is not the only writer a document has - a save the person asked for
   * a moment earlier may still be in flight - so the agent's writes take their
   * place in the same queue rather than racing it.
   */
  queueWrite: (tabId: string, write: () => Promise<FileMetadata>) => Promise<FileMetadata>;
}

export interface DocumentAgent {
  state: DocumentAgentState;
  start: (input: DocumentAgentStart) => void;
  stop: () => void;
  /** Put a document back to the bytes it had before its last turn. */
  revert: (tabId: string) => void;
  dismissNotice: () => void;
  /**
   * End any turn running in one of these worktrees and put its document back.
   *
   * Answers false when that could not be achieved, which is the only honest
   * answer a caller about to delete the folder can act on.
   */
  settleForThreads: (threadIds: ReadonlySet<string>) => Promise<boolean>;
}

/**
 * Ownership of a session that has been asked for but has no handle yet.
 *
 * Creating a session is an await, and during it the document is already locked
 * while there is nothing for Stop to hold. The intent to give ownership up is
 * recorded here instead, so a session that arrives afterwards is disposed of
 * the way the person meant rather than left running with no owner.
 */
interface PendingStart {
  cancelled: 'stopped' | null;
}

/** The document a turn is bound to, captured when it starts. */
interface Target {
  tabId: string;
  threadId: string;
  path: string;
  /** The bytes to put back if the turn does not complete normally. */
  baseline: string;
  agentLabel: string;
}

/**
 * How long a caller that must settle a turn will wait for it.
 *
 * Bounded because the caller is usually about to remove the worktree, and a
 * removal that waits forever is worse than one that refuses and says so.
 */
const SETTLE_TIMEOUT_MS = 20_000;

const EMPTY: DocumentAgentState = { run: null, notice: null, undo: null };

/**
 * A document turn is owned by the thread whose worktree holds the file. Native
 * resolves that thread to a working directory, so the renderer never names one.
 */
function documentTurnScope(threadId: string): TurnScope {
  return {
    create: (harnessId, modelId) => createDocumentHarnessSession(threadId, harnessId, modelId),
    send: (sessionId, text) => sendDocumentHarnessText(threadId, sessionId, text),
    close: (sessionId) => closeDocumentHarnessSession(threadId, sessionId),
  };
}

/**
 * The instruction, and the four rules that keep a turn to one file.
 *
 * They are guidance, not a sandbox: the agent runs with its normal tool access.
 * What is actually enforced is downstream - the document is restored whenever a
 * turn ends abnormally, and every other file in the worktree remains visible in
 * Changes exactly as it would for any other agent edit.
 */
export function documentTurnPrompt(path: string, instruction: string): string {
  return [
    'You are editing one Markdown document for a person using the Exec editor.',
    `The document is ${path}.`,
    'Read it, apply the request below, and write the complete updated document back to that exact path.',
    'Write it through a sibling temporary file and an atomic rename, so the document is never half-written.',
    'The person is watching the document while you work. When the request needs several sections, write the whole document again after each one rather than only at the end, so they see it fill in. Every write must be a complete, valid document.',
    'Preserve every byte the request does not ask you to change, including the file name.',
    'Do not create, delete, or modify any other file.',
    'Do not answer in prose. The updated document is your only deliverable.',
    '',
    `The request: ${instruction}`,
  ].join('\n');
}

/**
 * The reason to show, preferring the one native already wrote.
 *
 * A finite command rejects with a `ServiceError`, not an `Error`, so an
 * `instanceof` check alone silently discards copy that was reviewed for exactly
 * this moment - such as a file that changed on disk under the editor.
 */
function failureCopy(error: unknown, fallback: string): string {
  if (isServiceError(error)) return error.message;
  return error instanceof Error && error.message ? error.message : fallback;
}

/** Read the document from disk, or null when it cannot be taken as text. */
async function readDocument(
  path: string,
): Promise<{ content: string; metadata: FileMetadata } | null> {
  try {
    // Metadata first. If the file changes between these two reads, the metadata
    // is the stale half, so the next save is refused rather than overwriting a
    // change nobody has seen - the safe direction to be wrong in.
    const metadata = await getFileMetadata(path);
    if (metadata.mode !== 'editable') return null;
    const file = await readWorkspaceFile(path);
    return { content: file.content, metadata };
  } catch {
    return null;
  }
}

export function useDocumentAgent(io: DocumentAgentIO): DocumentAgent {
  const [state, setState] = useState<DocumentAgentState>(EMPTY);
  // The async flow below reads state across awaits, where the render-time value
  // is already the value from before. One writer keeps the two in lockstep.
  const stateRef = useRef(state);
  const ioRef = useRef(io);
  ioRef.current = io;
  const handleRef = useRef<AgentTurnHandle | null>(null);
  const pendingStartRef = useRef<PendingStart | null>(null);
  const stoppedRef = useRef(false);
  // The live turn's document and its pre-turn bytes. Held here rather than
  // rebuilt from the tab, so Stop restores what the turn actually started from
  // even if the tab has moved on.
  const targetRef = useRef<Target | null>(null);

  const update = useCallback(
    (next: (current: DocumentAgentState) => DocumentAgentState): void => {
      stateRef.current = next(stateRef.current);
      setState(stateRef.current);
    },
    [],
  );

  const enter = useCallback((phase: DocumentAgentPhase, recovery: DocumentAgentRecovery | null): void => {
    update((current) => current.run
      ? { ...current, run: { ...current.run, phase, recovery } }
      : current);
  }, [update]);

  /**
   * Give up ownership of the handle. Only a session proven closed may be
   * released: anything else is a live agent that Stop no longer has a grip on.
   */
  const releaseIfClosed = useCallback((): void => {
    if (handleRef.current && !handleRef.current.isClosed()) return;
    handleRef.current = null;
  }, []);

  /** End the run, leaving one line about how it went. */
  const finish = useCallback(
    (target: Target, message: string, undo: DocumentAgentState['undo']): void => {
      releaseIfClosed();
      update((current) => ({
        run: null,
        notice: { tabId: target.tabId, message },
        undo,
      }));
    },
    [releaseIfClosed, update],
  );

  /**
   * Put the document back to its pre-turn bytes, and stay locked if that cannot
   * be done. `agentStopped` decides whether keeping the agent's text is a safe
   * thing to offer.
   */
  const restore = useCallback(
    async (target: Target, message: string, agentStopped: boolean): Promise<void> => {
      enter('settling', null);
      const current = await readDocument(target.path);
      if (current && current.content === target.baseline) {
        // The agent never wrote, or wrote the same bytes. Nothing to put back.
        ioRef.current.adopt(target.tabId, target.baseline, current.metadata);
        finish(target, message, null);
        return;
      }
      try {
        // Deliberately unguarded by an expected timestamp: this replaces exactly
        // the change a guard would refuse, and the bytes it writes are the ones
        // the person last saw. It goes through the native restore rather than an
        // ordinary save because the states worth restoring from are the ones a
        // save refuses - a document that was deleted, linked away, or grown past
        // what the editor will open.
        const metadata = await ioRef.current.queueWrite(target.tabId, () =>
          restoreMarkdownWorkspaceFile(target.threadId, target.path, target.baseline));
        ioRef.current.adopt(target.tabId, target.baseline, metadata);
        finish(target, message, null);
      } catch {
        /**
         * Take what the agent left instead of the person's bytes.
         *
         * Only reachable once the agent is proven stopped, and only useful when
         * what it left can still be opened as a document. When it cannot, the
         * offer is withdrawn and says why: a button that does nothing is worse
         * than no button.
         */
        const keepAgentText = async (): Promise<void> => {
          const disk = await readDocument(target.path);
          if (!disk) {
            enter('blocked', {
              ...held,
              message: `What ${target.agentLabel} left cannot be opened as a document.`,
              onKeepAgentText: null,
            });
            return;
          }
          ioRef.current.adopt(target.tabId, disk.content, disk.metadata);
          finish(target, `Kept what ${target.agentLabel} wrote.`, {
            tabId: target.tabId,
            path: target.path,
            content: target.baseline,
            agentLabel: target.agentLabel,
          });
        };
        const held: DocumentAgentRecovery = {
          kind: 'restore-failed',
          message: `${target.agentLabel} changed this document and it couldn't be put back.`,
          retryLabel: 'Restore the document',
          onRetry: () => void restore(target, 'The document is back to where it was.', agentStopped),
          onKeepAgentText: agentStopped ? () => void keepAgentText() : null,
        };
        enter('blocked', held);
      }
    },
    [enter, finish],
  );

  /**
   * End a turn and put the document back, in that order.
   *
   * The order is the design. The session must be proven closed before the
   * document is restored; restoring first would race the agent's final write and
   * could leave a file that is half agent and half person, which is worse than
   * either alone. A close that failed is not a stop, so it holds here with the
   * close still on offer and the handle still owned.
   */
  const terminate = useCallback(
    async (handle: AgentTurnHandle, target: Target, message: string): Promise<void> => {
      enter('settling', null);
      try {
        await handle.stop();
      } catch {
        enter('blocked', {
          kind: 'stop-failed',
          message: `${target.agentLabel} couldn't be stopped, so this document stays locked until it is.`,
          retryLabel: 'Try stopping again',
          onRetry: () => void terminate(handle, target, message),
          onKeepAgentText: null,
        });
        return;
      }
      releaseIfClosed();
      await restore(target, message, true);
    },
    [enter, releaseIfClosed, restore],
  );

  const run = useCallback(async (input: DocumentAgentStart): Promise<void> => {
    const tab = ioRef.current.read(input.tabId);
    if (!tab || !input.harnessId) return;
    const target: Target = {
      tabId: tab.id,
      threadId: tab.threadId,
      // Filled in after the flush below. A document that has never been saved
      // has no path until then, and the flush is what gives it one.
      path: '',
      baseline: tab.content,
      agentLabel: input.agentLabel,
    };
    stoppedRef.current = false;
    targetRef.current = target;
    // Ownership is claimed before anything is awaited, and before the session it
    // will eventually name exists. Preparing a document is several awaits long,
    // the document is already locked during them, and a Stop that landed there
    // used to have nothing at all to hold.
    const pendingStart: PendingStart = { cancelled: null };
    pendingStartRef.current = pendingStart;
    // Whether a real turn exists yet. Until it does, every ending belongs to
    // this function; after it, endings belong to `stop` and `terminate`.
    let admitted = false;
    let stopWatching: (() => void) | null = null;
    update(() => ({
      run: {
        tabId: target.tabId,
        threadId: target.threadId,
        phase: 'running',
        agentLabel: target.agentLabel,
        startedAt: Date.now(),
        activity: null,
        recovery: null,
      },
      notice: null,
      undo: null,
    }));

    /**
     * End before the agent could have written anything. Nothing is restored
     * because nothing ran: the document is still exactly as it was.
     */
    const abandon = (message: string): void => {
      update(() => ({ run: null, notice: { tabId: target.tabId, message }, undo: null }));
    };

    try {
      // The agent reads the file, so what is on disk must be what is on screen.
      try {
        await ioRef.current.flush(target.tabId);
      } catch (error) {
        abandon(failureCopy(error, "Couldn't save this document before starting. Try again."));
        return;
      }
      if (pendingStart.cancelled) {
        abandon('Stopped. The document is unchanged.');
        return;
      }
      // The agent edits a file, so a document that was still a draft is one
      // now: the flush above created it, and this is where it acquires the path
      // everything after this point works against.
      const saved = ioRef.current.read(target.tabId);
      if (!saved?.path) {
        abandon("Couldn't save this document before starting. Try again.");
        return;
      }
      target.path = saved.path;
      // Read back rather than assumed: the baseline any abnormal end restores
      // has to be bytes that were genuinely on disk.
      const before = await readDocument(target.path);
      if (!before) {
        abandon("Couldn't read this document before starting.");
        return;
      }
      if (pendingStart.cancelled) {
        abandon('Stopped. The document is unchanged.');
        return;
      }
      target.baseline = before.content;

      const handle = await startAgentTurn(
        documentTurnScope(target.threadId),
        input.harnessId,
        input.modelId || 'default',
        documentTurnPrompt(target.path, input.instruction),
        (progress) => {
          // Only while the turn is the one on screen. A late event arriving
          // during settling would describe work that is already being undone.
          update((current) => current.run?.phase === 'running'
            ? { ...current, run: { ...current.run, activity: progress.label } }
            : current);
        },
      );
      handleRef.current = handle;
      // The document follows the file while the agent writes it. The editor is
      // read-only for the whole turn, so there is no buffer to lose, and the
      // baseline an abnormal end restores was taken before any of this.
      stopWatching = watchDocumentWrites(target.path, before.metadata, (written) => {
        if (stateRef.current.run?.phase !== 'running') return;
        ioRef.current.adopt(target.tabId, written.content, written.metadata);
      });
      // From here a turn exists, so ending it is `stop`'s job rather than this
      // function's. Before here nothing ran, and this function still owns the
      // document - including when Stop has already been pressed.
      admitted = true;
      if (pendingStart.cancelled) {
        // Stop landed while the session was being created. It is a real turn
        // now, so it ends the way every other stop ends one.
        await terminate(handle, target, 'Stopped. The document is unchanged.');
        return;
      }

      const termination = await handle.settled;
      if (termination.kind === 'uncontrolled') {
        // The session was never proven closed, so the agent may still be
        // writing. Nothing may be restored or adopted until it is.
        await terminate(handle, target, 'The document is back to where it was.');
        return;
      }
      // A stopped turn is a normal outcome, and `stop` owns its restore.
      if (termination.kind === 'stopped' || stoppedRef.current) return;
      if (termination.kind === 'failed') {
        await restore(target, termination.message, true);
        return;
      }

      const after = await readDocument(target.path);
      // Stop can land while disk is being read; it owns the restore, so deciding
      // anything here would decide against a document already being put back.
      if (stoppedRef.current) return;
      if (!after) {
        await restore(target, `${target.agentLabel} couldn't finish. Try again.`, true);
        return;
      }
      if (after.content === target.baseline) {
        finish(target, `${target.agentLabel} made no changes`, null);
        return;
      }
      ioRef.current.adopt(target.tabId, after.content, after.metadata);
      finish(target, `${target.agentLabel} updated this document`, {
        tabId: target.tabId,
        path: target.path,
        content: target.baseline,
        agentLabel: target.agentLabel,
      });
    } catch (error) {
      if (!admitted) {
        // The session never came into existence, so there is nothing to restore
        // and nobody else to end this run. Stop pressed during a creation that
        // then failed used to leave the document locked forever, because it
        // deferred to a `stop` that had no turn to act on.
        abandon(stoppedRef.current
          ? 'Stopped. The document is unchanged.'
          : failureCopy(error, `${target.agentLabel} couldn't start. Try again.`));
        return;
      }
      if (stoppedRef.current) return;
      // The turn failed after the agent may already have written, so this is a
      // restore like any other abnormal end - not a bare error message.
      await restore(
        target,
        failureCopy(error, `${target.agentLabel} couldn't finish. Try again.`),
        true,
      );
    } finally {
      stopWatching?.();
      if (pendingStartRef.current === pendingStart) pendingStartRef.current = null;
      releaseIfClosed();
      // Kept while a blocked run still needs it to retry; cleared as soon as the
      // turn is genuinely finished with.
      if (!stateRef.current.run) targetRef.current = null;
    }
  }, [finish, releaseIfClosed, restore, terminate, update]);

  const start = useCallback((input: DocumentAgentStart): void => {
    // One turn at a time, and never a second one behind a document held in
    // recovery.
    if (stateRef.current.run || !input.instruction.trim()) return;
    void run(input);
  }, [run]);

  const stop = useCallback((): void => {
    const current = stateRef.current.run;
    if (!current || current.phase !== 'running') return;
    stoppedRef.current = true;
    const handle = handleRef.current;
    if (!handle) {
      // The session is still being created. `run` disposes of whatever it gets
      // back; without this the person's Stop would land on nothing at all.
      if (pendingStartRef.current) pendingStartRef.current.cancelled = 'stopped';
      return;
    }
    const target = targetRef.current;
    if (!target) return;
    void terminate(handle, target, 'Stopped. The document is unchanged.');
  }, [terminate]);

  const revert = useCallback((tabId: string): void => {
    const undo = stateRef.current.undo;
    if (stateRef.current.run || !undo || undo.tabId !== tabId) return;
    // Reverting discards whatever is on disk, so it may not also discard an
    // edit the person made after the turn. The surface hides the action in that
    // case; this is the boundary that makes it true.
    const tab = ioRef.current.read(tabId);
    if (!tab?.metadata || tab.path !== undo.path || tab.content !== tab.savedContent) return;
    const expectedModifiedAt = tab.metadata.modifiedAt;
    const target: Target = {
      tabId,
      threadId: tab.threadId,
      path: undo.path,
      baseline: undo.content,
      agentLabel: undo.agentLabel,
    };
    // A revert is a write, so it takes the document the same way a turn does:
    // locked while it runs, and holding the one run slot, so nothing else can
    // type into it, save it, or start an agent on it midway through.
    targetRef.current = target;
    update((current) => ({
      ...current,
      run: {
        tabId,
        threadId: tab.threadId,
        phase: 'settling',
        agentLabel: undo.agentLabel,
        startedAt: Date.now(),
        activity: null,
        recovery: null,
      },
      notice: null,
    }));
    void (async () => {
      try {
        // Guarded, unlike the restore inside a turn: nothing here is racing an
        // agent, so a document that changed on disk since the turn is a change
        // this person has not seen, and overwriting it would be the same
        // mistake in the other direction.
        const metadata = await ioRef.current.queueWrite(tabId, () =>
          writeWorkspaceFile(undo.path, undo.content, expectedModifiedAt));
        ioRef.current.adopt(tabId, undo.content, metadata);
        update(() => ({
          run: null,
          notice: { tabId, message: 'Reverted to before the agent ran.' },
          undo: null,
        }));
      } catch (error) {
        update((current) => ({
          ...current,
          run: null,
          notice: {
            tabId,
            message: failureCopy(error, "Couldn't revert this document. Try again."),
          },
        }));
      } finally {
        if (targetRef.current === target) targetRef.current = null;
      }
    })();
  }, [update]);

  const dismissNotice = useCallback((): void => {
    update((current) => current.notice ? { ...current, notice: null } : current);
  }, [update]);

  /**
   * End any turn in these worktrees and put its document back.
   *
   * Used before a worktree is archived or deleted. The wait is bounded and the
   * answer is honest: false means the folder may still be under an agent, or
   * holds bytes the person never accepted, and the caller must not proceed.
   */
  const settleForThreads = useCallback(async (threadIds: ReadonlySet<string>): Promise<boolean> => {
    const affected = (): DocumentAgentRun | null => {
      const run = stateRef.current.run;
      return run && threadIds.has(run.threadId) ? run : null;
    };
    const current = affected();
    if (!current) return true;
    // A turn already held in recovery cannot be settled from here: it is waiting
    // on a person, and removing the worktree under it would destroy the only
    // copy of what they have not accepted yet.
    if (current.phase === 'blocked') return false;
    stop();
    const deadline = Date.now() + SETTLE_TIMEOUT_MS;
    while (affected() && Date.now() < deadline) {
      await new Promise((resolve) => window.setTimeout(resolve, 100));
    }
    return affected() === null;
  }, [stop]);

  // Final safety net for a console that goes away with a turn still live.
  //
  // The session is closed first, and only a proven close is followed by putting
  // the document back, because writing behind an agent that may still be running
  // is the one thing worse than leaving its bytes in place. This runs during
  // teardown, so it is best effort by nature: a window that is being destroyed
  // may not survive the write. What it does guarantee is that no restore is
  // attempted behind a live agent.
  useEffect(() => () => {
    if (pendingStartRef.current) pendingStartRef.current.cancelled = 'stopped';
    const handle = handleRef.current;
    const target = targetRef.current;
    handleRef.current = null;
    if (!handle) return;
    void (async () => {
      try {
        await handle.stop();
      } catch {
        handle.release();
        return;
      }
      if (!target) return;
      await restoreMarkdownWorkspaceFile(target.threadId, target.path, target.baseline)
        .catch(() => undefined);
    })();
  }, []);

  return { state, start, stop, revert, dismissNotice, settleForThreads };
}
