/**
 * MergeCoordinator — serialized AI-owned worker merge policy.
 *
 * Worker worktrees should never leave conflict resolution to the user. This
 * coordinator serializes merges into the session branch, aborts conflicts,
 * records a retry/discard outcome, and calls cleanup hooks for temporary worker
 * worktrees. Data flow: WorkerWorkspace -> git merge -> verify -> cleanup.
 */

import type {
  GitRunner,
  SessionWorkspace,
  WorkerWorkspace,
} from './sessionWorkspaceManager.js';

export type MergeOutcomeState = 'merged' | 'discarded' | 'failed';

export interface MergeOutcome {
  state: MergeOutcomeState;
  workerId: string;
  branch: string;
  summary: string;
  conflictHandled: boolean;
  userActionRequired: boolean;
  verification?: 'passed' | 'failed' | 'skipped';
}

export interface MergeInput {
  session: SessionWorkspace;
  worker: WorkerWorkspace;
  verify?: () => Promise<boolean>;
}

export interface MergeCoordinatorOptions {
  git: GitRunner;
  cleanupWorkerWorkspace?: (repoRoot: string, workerId: string) => Promise<WorkerWorkspace | null>;
}

/** Serialize worker merges and hide conflict mechanics from user flows. */
export class MergeCoordinator {
  private chain: Promise<void> = Promise.resolve();

  constructor(private readonly opts: MergeCoordinatorOptions) {}

  /** Queue one worker merge. Calls run one at a time even when invoked together. */
  merge(input: MergeInput): Promise<MergeOutcome> {
    const run = this.chain.then(() => this.mergeNow(input));
    this.chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async mergeNow(input: MergeInput): Promise<MergeOutcome> {
    let conflictHandled = false;
    try {
      await this.opts.git.run(input.session.repoRoot, ['checkout', input.session.sessionBranch]);
      await this.opts.git.run(input.session.repoRoot, [
        'merge',
        '--no-ff',
        '--no-edit',
        input.worker.branch,
      ]);
      const verified = input.verify ? await input.verify() : true;
      await this.cleanup(input);
      if (!verified) {
        return {
          state: 'failed',
          workerId: input.worker.workerId,
          branch: input.worker.branch,
          summary: 'Merged worker changes, but verification failed.',
          conflictHandled,
          userActionRequired: false,
          verification: 'failed',
        };
      }
      return {
        state: 'merged',
        workerId: input.worker.workerId,
        branch: input.worker.branch,
        summary: 'Merged worker changes into the session branch.',
        conflictHandled,
        userActionRequired: false,
        verification: input.verify ? 'passed' : 'skipped',
      };
    } catch {
      conflictHandled = true;
      const mergeAborted = await this.abortMerge(input.session.repoRoot);
      const workspaceCleaned = await this.cleanup(input);
      const cleanupFailed = !mergeAborted || !workspaceCleaned;
      return {
        state: 'discarded',
        workerId: input.worker.workerId,
        branch: input.worker.branch,
        summary: cleanupFailed
          ? 'Worker changes conflicted and cleanup was incomplete. Review the worktree before retrying.'
          : 'Worker changes conflicted; Exec discarded them for an internal retry.',
        conflictHandled,
        userActionRequired: cleanupFailed,
        verification: 'skipped',
      };
    }
  }

  private async abortMerge(repoRoot: string): Promise<boolean> {
    try {
      await this.opts.git.run(repoRoot, ['merge', '--abort']);
      return true;
    } catch {
      return false;
    }
  }

  private async cleanup(input: MergeInput): Promise<boolean> {
    if (!this.opts.cleanupWorkerWorkspace) return true;
    try {
      await this.opts.cleanupWorkerWorkspace(input.session.repoRoot, input.worker.workerId);
      return true;
    } catch {
      return false;
    }
  }
}
