/** Pure native-command argument builders retained for direct contract testing. */
export const gitStatusArgs = (worktreePath: string): { worktree_path: string } => ({
  worktree_path: worktreePath,
});

export const gitFileAtHeadArgs = (
  worktreePath: string,
  relPath: string,
): { worktree_path: string; rel_path: string } => ({
  worktree_path: worktreePath,
  rel_path: relPath,
});

export const gitReviewStatusArgs = (
  worktreePath: string,
  baseBranch: string,
): { worktree_path: string; base_branch: string } => ({
  worktree_path: worktreePath,
  base_branch: baseBranch,
});

export const gitFileAtBaseArgs = (
  worktreePath: string,
  baseBranch: string,
  relPath: string,
): { worktree_path: string; base_branch: string; rel_path: string } => ({
  worktree_path: worktreePath,
  base_branch: baseBranch,
  rel_path: relPath,
});
