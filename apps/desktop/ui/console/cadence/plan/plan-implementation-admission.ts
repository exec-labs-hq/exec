/**
 * Implementation-workspace admission, separate from React state.
 *
 * The admission sequence owns no UI. It makes the irreversible ordering easy
 * to test: find or claim one worktree, materialize its exact plan snapshot,
 * create a session, send the first request, then open the workspace.
 */
import type { PlanImplementationRequest } from "./plan-run.js";

export interface ImplementationThread {
  id: string;
  worktreePath: string;
}

export interface ImplementationSession {
  id: string;
  harnessId: string;
  modelId: string | null;
}

/** The composition root may need to reload local workspace state to resolve a claim. */
export type ExistingWorktreeResolution<Thread extends ImplementationThread> = Thread | null | "unavailable";

/** A machine-readable result keeps user-facing recovery copy in the caller. */
export class ImplementationWorkspaceUnavailableError extends Error {
  constructor() {
    super("implementation_workspace_unavailable");
    this.name = "ImplementationWorkspaceUnavailableError";
  }
}

/**
 * A second Run while the first agent is still going.
 *
 * The worktree claim is not enough on its own: it is happy to hand the same
 * worktree back for a reused session, which is exactly what a retry needs. One
 * live agent per plan is a separate contract, and the product depends on it -
 * the task declaration is one file per plan, so two agents would overwrite each
 * other's answer and the interface would name one task for two workers.
 */
export class PlanImplementationAlreadyRunningError extends Error {
  constructor() {
    super("This plan already has an active implementation session.");
    this.name = "PlanImplementationAlreadyRunningError";
  }
}

export interface PlanImplementationAdmissionPorts<Thread extends ImplementationThread> {
  resolveExistingWorktree: (planId: string) => Promise<ExistingWorktreeResolution<Thread>>;
  createWorktree: () => Promise<Thread>;
  /**
   * Whether this worktree still has a live coding session.
   *
   * Answered from the durable conversation index rather than from open tabs or
   * in-memory state, so it survives a reload and is the same source the
   * workspace uses to decide whether an agent is running.
   */
  hasActiveSession: (thread: Thread) => Promise<boolean>;
  claimWorktree: (thread: Thread, planRevisionId: string) => Promise<void>;
  materializeSnapshot: (thread: Thread, planRevisionId: string, body: string) => Promise<void>;
  /** Clear any previous run's task declaration and install its ignore rule. */
  prepareTaskDeclaration: (thread: Thread) => Promise<void>;
  createSession: (thread: Thread) => Promise<ImplementationSession>;
  sendFirstRequest: (session: ImplementationSession, prompt: string) => Promise<void>;
  closeSession: (sessionId: string) => Promise<void>;
  openWorkspace: (
    thread: Thread,
    session: ImplementationSession,
    options: { fresh: boolean },
  ) => void;
  nameWorkspaceChat: (sessionId: string, planTitle: string) => void;
  buildPrompt: (request: PlanImplementationRequest) => string;
}

export interface PlanImplementationAdmission<Thread extends ImplementationThread> {
  thread: Thread;
  session: ImplementationSession;
  reusedWorktree: boolean;
}

/**
 * Admit a coding session only after its durable workspace and exact confirmed
 * snapshot exist. A failed session deliberately leaves the claimed worktree
 * intact, because retrying it is safer than silently creating a second one.
 */
export async function admitPlanImplementation<Thread extends ImplementationThread>(
  request: PlanImplementationRequest,
  ports: PlanImplementationAdmissionPorts<Thread>,
): Promise<PlanImplementationAdmission<Thread>> {
  const resolved = await ports.resolveExistingWorktree(request.plan.id);
  if (resolved === "unavailable") throw new ImplementationWorkspaceUnavailableError();
  const existing = resolved;
  // Refuse before anything is claimed, materialized, or cleared. A second agent
  // admitted here would share one task-declaration file with the first, so the
  // plan would report a single current task for two workers, and preparation
  // below would wipe the running agent's declaration on its way past.
  if (existing !== null && await ports.hasActiveSession(existing)) {
    throw new PlanImplementationAlreadyRunningError();
  }
  const thread = existing ?? await ports.createWorktree();
  const reusedWorktree = existing !== null;
  // Claim before materializing or creating a session. Every later failure
  // therefore has one durable, discoverable worktree that a retry reuses. A
  // repeat claim refreshes its latest confirmed revision without changing its
  // thread, so the stored association documents exactly what Run is using.
  await ports.claimWorktree(thread, request.confirmedPlanRevisionId);
  await ports.materializeSnapshot(thread, request.confirmedPlanRevisionId, request.confirmedPlanBody);
  // Before the session, so the agent's first act cannot race a stale file, and
  // before the prompt that tells it where to write.
  //
  // A failure here stops admission. It looks like a small thing to swallow, and
  // it is not: this call clears the previous run's declaration and installs the
  // ignore rule for the file the very next prompt tells the agent to write.
  // Continuing would either show one agent's task against another's work, or
  // walk an untracked-by-design file straight into the person's next commit.
  //
  // Reaching here already proves the worktree is writable, because the snapshot
  // above did far more IO, so this is close to unreachable in practice. When it
  // does fire the claimed worktree survives for a retry, exactly as it does for
  // every other failure in this sequence.
  await ports.prepareTaskDeclaration(thread);

  const session = await ports.createSession(thread);
  try {
    await ports.sendFirstRequest(session, ports.buildPrompt(request));
  } catch (error) {
    // The workspace survives for a retry, but an empty session does not. Close
    // it before surfacing the original send error to the caller.
    await ports.closeSession(session.id).catch(() => undefined);
    throw error;
  }

  // Preserve the tab layout of a reused workspace. Starting a new coding
  // session must not discard its existing terminal, diff, or chat tabs.
  ports.openWorkspace(thread, session, { fresh: !reusedWorktree });
  // The generated system prompt is not a useful tab label. Preserve the
  // person's plan title just like ordinary free-flow uses their first words.
  ports.nameWorkspaceChat(session.id, request.plan.title);
  return { thread, session, reusedWorktree };
}
