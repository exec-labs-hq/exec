/**
 * SessionWorkspaceManager — git branch/worktree isolation primitives.
 *
 * The product object is a durable session branch. Worker worktrees are hidden,
 * temporary execution sandboxes that can be merged or discarded later. This
 * manager only creates and cleans those workspaces; merge policy lives in a
 * later coordinator. Data flow: session/task ids -> scoped git worktree commands
 * -> cleanup registry.
 */

import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { nonInteractiveGitEnv, runProcess } from '../reliability/processSupervisor.js';

/** Durable workspace metadata for one user-visible session. */
export interface SessionWorkspace {
  sessionId: string;
  repoRoot: string;
  baseBranch: string;
  sessionBranch: string;
  sessionWorktreePath: string;
  createdAt: number;
}

/** Hidden temporary checkout owned by one background worker. */
export interface WorkerWorkspace {
  workerId: string;
  taskId: string;
  branch: string;
  path: string;
  parentSessionBranch: string;
  cleanupState: 'pending' | 'cleaned' | 'failed';
}

export interface SessionWorkspaceInput {
  sessionId: string;
  repoRoot: string;
  baseBranch?: string;
}

export interface WorkerWorkspaceInput {
  session: SessionWorkspace;
  workerId: string;
  taskId: string;
}

export interface GitRunner {
  run(repoRoot: string, args: readonly string[], signal?: AbortSignal): Promise<string>;
}

export interface SessionWorkspaceManagerOptions {
  worktreeRoot?: string;
  git?: GitRunner;
  now?: () => number;
}

/** Git-backed workspace manager with injectable command runner for tests. */
export class SessionWorkspaceManager {
  private readonly worktreeRoot: string;
  private readonly git: GitRunner;
  private readonly now: () => number;
  private workerRegistry = new Map<string, WorkerWorkspace>();

  constructor(options: SessionWorkspaceManagerOptions = {}) {
    this.worktreeRoot = resolve(options.worktreeRoot ?? join(tmpdir(), "exec-worktrees"));
    this.git = options.git ?? new ExecFileGitRunner();
    this.now = options.now ?? (() => Date.now());
  }

  /** Create or re-point the user-visible session branch/worktree. */
  async createSessionWorkspace(input: SessionWorkspaceInput): Promise<SessionWorkspace> {
    const repoRoot = resolve(input.repoRoot);
    const sessionId = safeSegment(input.sessionId);
    const baseBranch = input.baseBranch ?? (await this.currentBranch(repoRoot));
    const sessionBranch = `exec/session/${sessionId}`;
    const sessionWorktreePath = join(this.worktreeRoot, 'sessions', sessionId);
    await mkdir(join(this.worktreeRoot, 'sessions'), { recursive: true });
    await this.git.run(repoRoot, [
      'worktree',
      'add',
      '-B',
      sessionBranch,
      sessionWorktreePath,
      baseBranch,
    ]);
    return {
      sessionId,
      repoRoot,
      baseBranch,
      sessionBranch,
      sessionWorktreePath,
      createdAt: this.now(),
    };
  }

  /** Create a hidden temporary worker worktree from the session branch. */
  async createWorkerWorkspace(input: WorkerWorkspaceInput): Promise<WorkerWorkspace> {
    const workerId = safeSegment(input.workerId);
    const taskId = safeSegment(input.taskId);
    const branch = `exec/worker/${safeSegment(input.session.sessionId)}/${workerId}`;
    const path = join(this.worktreeRoot, 'workers', safeSegment(input.session.sessionId), workerId);
    await mkdir(join(this.worktreeRoot, 'workers', safeSegment(input.session.sessionId)), {
      recursive: true,
    });
    await this.git.run(input.session.repoRoot, [
      'worktree',
      'add',
      '-B',
      branch,
      path,
      input.session.sessionBranch,
    ]);
    const workspace: WorkerWorkspace = {
      workerId,
      taskId,
      branch,
      path,
      parentSessionBranch: input.session.sessionBranch,
      cleanupState: 'pending',
    };
    this.workerRegistry.set(workerId, workspace);
    return workspace;
  }

  /** Best-effort cleanup for one temporary worker worktree and branch. */
  async cleanupWorkerWorkspace(repoRoot: string, workerId: string): Promise<WorkerWorkspace | null> {
    const workspace = this.workerRegistry.get(safeSegment(workerId));
    if (!workspace) return null;
    try {
      await this.git.run(resolve(repoRoot), ['worktree', 'remove', '--force', workspace.path]);
      await this.git.run(resolve(repoRoot), ['branch', '-D', workspace.branch]);
      workspace.cleanupState = 'cleaned';
      this.workerRegistry.delete(workspace.workerId);
      return { ...workspace };
    } catch {
      workspace.cleanupState = 'failed';
      return { ...workspace };
    }
  }

  /** Cleanup every registered worker workspace for a repo. */
  async cleanupAll(repoRoot: string): Promise<WorkerWorkspace[]> {
    const results: WorkerWorkspace[] = [];
    for (const workerId of [...this.workerRegistry.keys()]) {
      const result = await this.cleanupWorkerWorkspace(repoRoot, workerId);
      if (result) results.push(result);
    }
    return results;
  }

  /** Snapshot of pending cleanup state for diagnostics. */
  pendingWorkerWorkspaces(): WorkerWorkspace[] {
    return [...this.workerRegistry.values()].map((workspace) => ({ ...workspace }));
  }

  private async currentBranch(repoRoot: string): Promise<string> {
    const branch = await this.git.run(repoRoot, ['rev-parse', '--abbrev-ref', 'HEAD']);
    return branch.trim() || 'HEAD';
  }
}

class ExecFileGitRunner implements GitRunner {
  async run(repoRoot: string, args: readonly string[], signal?: AbortSignal): Promise<string> {
    const result = await runProcess({
      program: 'git',
      args: ['-C', repoRoot, ...args],
      cwd: repoRoot,
      env: nonInteractiveGitEnv,
      signal,
      policy: {
        inactivityTimeoutMs: 15_000,
        hardTimeoutMs: 60_000,
        outputLimitBytes: 512 * 1024,
      },
    });
    if (result.terminalState !== 'succeeded') {
      const reason = result.terminalState === 'cancelled'
        ? 'The workspace operation was cancelled.'
        : result.terminalState === 'timed_out'
          ? 'The workspace operation timed out.'
          : 'The workspace operation failed.';
      throw new Error(reason);
    }
    return result.stdout;
  }
}

function safeSegment(value: string): string {
  const segment = value
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return segment || 'workspace';
}
