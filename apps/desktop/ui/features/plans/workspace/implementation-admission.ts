import type { PlanImplementationRequest } from "../model/implementation.js";

export interface ImplementationThread { id: string; worktreePath: string; }
export interface ImplementationSession { id: string; harnessId: string; modelId: string | null; }
export type ExistingWorktreeResolution<Thread extends ImplementationThread> = Thread | null | "unavailable";

export class ImplementationWorkspaceUnavailableError extends Error {
  constructor() { super("implementation_workspace_unavailable"); this.name = "ImplementationWorkspaceUnavailableError"; }
}
export class PlanImplementationAlreadyRunningError extends Error {
  constructor() { super("This plan already has an active implementation session."); this.name = "PlanImplementationAlreadyRunningError"; }
}

export interface PlanImplementationAdmissionPorts<Thread extends ImplementationThread> {
  resolveExistingWorktree: (planId: string) => Promise<ExistingWorktreeResolution<Thread>>;
  createWorktree: () => Promise<Thread>;
  hasActiveSession: (thread: Thread) => Promise<boolean>;
  claimWorktree: (thread: Thread, planRevisionId: string) => Promise<void>;
  materializeSnapshot: (thread: Thread, planRevisionId: string, body: string) => Promise<void>;
  prepareTaskDeclaration: (thread: Thread) => Promise<void>;
  createSession: (thread: Thread) => Promise<ImplementationSession>;
  sendFirstRequest: (session: ImplementationSession, prompt: string) => Promise<void>;
  closeSession: (sessionId: string) => Promise<void>;
  openWorkspace: (thread: Thread, session: ImplementationSession, options: { fresh: boolean }) => void;
  nameWorkspaceChat: (sessionId: string, planTitle: string) => void;
  buildPrompt: (request: PlanImplementationRequest) => string;
}
export interface PlanImplementationAdmission<Thread extends ImplementationThread> {
  thread: Thread; session: ImplementationSession; reusedWorktree: boolean;
}

/** Admit exactly one durable implementation session for a confirmed plan. */
export async function admitPlanImplementation<Thread extends ImplementationThread>(
  request: PlanImplementationRequest,
  ports: PlanImplementationAdmissionPorts<Thread>,
): Promise<PlanImplementationAdmission<Thread>> {
  const resolved = await ports.resolveExistingWorktree(request.plan.id);
  if (resolved === "unavailable") throw new ImplementationWorkspaceUnavailableError();
  if (resolved !== null && await ports.hasActiveSession(resolved)) {
    throw new PlanImplementationAlreadyRunningError();
  }
  const thread = resolved ?? await ports.createWorktree();
  const reusedWorktree = resolved !== null;
  await ports.claimWorktree(thread, request.confirmedPlanRevisionId);
  await ports.materializeSnapshot(thread, request.confirmedPlanRevisionId, request.confirmedPlanBody);
  await ports.prepareTaskDeclaration(thread);
  const session = await ports.createSession(thread);
  try { await ports.sendFirstRequest(session, ports.buildPrompt(request)); }
  catch (error) { await ports.closeSession(session.id).catch(() => undefined); throw error; }
  ports.openWorkspace(thread, session, { fresh: !reusedWorktree });
  ports.nameWorkspaceChat(session.id, request.plan.title);
  return { thread, session, reusedWorktree };
}
