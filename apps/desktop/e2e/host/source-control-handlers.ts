import type { ChangeEntry } from '../../ui/entities/workspace/model/files.js';
import type {
  GitWorkspaceAction,
  GitWorkspaceFile,
  GitWorkspaceSnapshot,
  GitHistoryPage,
  GitBranchComparison,
} from '../../ui/platform/tauri/git/source-control-types.js';
import type {
  PrCollection,
  PrPage,
  PullRequestSnapshot,
  PullRequestCatalogPage,
} from '../../ui/platform/tauri/git/pull-request-types.js';
import type { PlaywrightTauriHost } from './tauri-host.js';
import { registerHostedSourceControlHandlers } from './source-control-hosted-handlers.js';

export interface SourceControlFixture {
  snapshot?: Partial<GitWorkspaceSnapshot>;
  pullRequest?: PullRequestSnapshot;
  catalog?: PullRequestCatalogPage;
  pages?: Partial<Record<PrCollection, PrPage>>;
  patches?: Record<string, { patch: string; tooLarge: boolean }>;
  logs?: Record<number, { text: string; truncated: boolean }>;
}
interface FixtureState {
  snapshot: GitWorkspaceSnapshot;
  sourceSignature: string;
  ownsFiles: boolean;
  sequence: number;
  hosted: SourceControlFixture;
}
const controls = new WeakMap<PlaywrightTauriHost, (root: string, fixture: SourceControlFixture) => void>();

/** Complex cursor sequences or hosted writes can use the host's existing overrideCommand seam. */
export function setSourceControlFixture(host: PlaywrightTauriHost, root: string, fixture: SourceControlFixture): void {
  const configure = controls.get(host);
  if (!configure) throw new Error('Source control fixtures are not registered.');
  configure(root, fixture);
}

function fault(code: string, message: string): never {
  throw { code, message, retryable: false };
}
function unsupported(): never {
  return fault('fixture_unsupported', 'Configure an explicit source control fixture for this action.');
}
function workingFiles(changes: readonly ChangeEntry[]): GitWorkspaceFile[] {
  return changes.map(({ status, ...file }) => ({
    ...file,
    indexStatus: status === 'U' ? 'U' : ' ',
    worktreeStatus: status,
  }));
}
function change(file: GitWorkspaceFile): ChangeEntry {
  const status = file.worktreeStatus.trim() || file.indexStatus.trim();
  return {
    path: file.path,
    ...(file.previousPath ? { previousPath: file.previousPath } : {}),
    status: ['A', 'D', 'U', 'R'].includes(status) ? (status as ChangeEntry['status']) : 'M',
    additions: file.additions,
    deletions: file.deletions,
  };
}

export function registerSourceControlHandlers(host: PlaywrightTauriHost): void {
  const { workspace } = host.state;
  const states = new Map<string, FixtureState>();
  const rootOf = (args: Record<string, unknown>): string =>
    String(args.worktree_path ?? workspace.threads[0]?.worktreePath ?? workspace.repositories[0]?.path ?? '/workspace');
  const touch = (root: string, state: FixtureState): void => {
    state.snapshot.revision = `${root}:fixture-${++state.sequence}`;
  };
  const stateAt = (root: string): FixtureState => {
    let state = states.get(root);
    const signature = JSON.stringify(workspace.gitChanges);
    if (!state) {
      const thread = workspace.threads.find((item) => item.worktreePath === root);
      const branch = thread?.branch ?? 'main';
      state = {
        sourceSignature: signature,
        ownsFiles: false,
        sequence: 0,
        hosted: {},
        snapshot: {
          isRepository: true,
          hasRemote: true,
          revision: '',
          branch,
          head: 'a'.repeat(40),
          upstream: `origin/${branch}`,
          ahead: 0,
          behind: 0,
          files: workingFiles(workspace.gitChanges),
          branches: [...new Set([branch, 'main'])].map((name) => ({
            name,
            current: name === branch,
            remote: false,
          })),
          commits: [],
          stashes: [],
          operation: null,
        },
      };
      touch(root, state);
      states.set(root, state);
    } else if (state.sourceSignature !== signature && !state.ownsFiles) {
      state.sourceSignature = signature;
      state.snapshot.files = workingFiles(workspace.gitChanges);
      touch(root, state);
    }
    return state;
  };
  controls.set(host, (root, fixture) => {
    const state = stateAt(root);
    state.hosted = { ...state.hosted, ...structuredClone(fixture) };
    if (fixture.snapshot) Object.assign(state.snapshot, structuredClone(fixture.snapshot));
    if (fixture.snapshot?.files) state.ownsFiles = true;
    touch(root, state);
  });
  const patch = (root: string, path: string): string => {
    const before = workspace.gitBaseContent;
    const after = workspace.files.get(`${root}/${path}`)?.content ?? '';
    const lines = (text: string): string[] =>
      text.split('\n').filter((line, index, all) => index !== all.length - 1 || line !== '');
    return `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1,${lines(before).length} +1,${lines(after).length} @@\n${lines(
      before,
    )
      .map((line) => `-${line}`)
      .join('\n')}\n${lines(after)
      .map((line) => `+${line}`)
      .join('\n')}\n`;
  };
  host.registerHandler('git_workspace_snapshot', (args) => structuredClone(stateAt(rootOf(args)).snapshot));
  host.registerHandler('git_workspace_diff', (args) => patch(rootOf(args), String(args.path ?? 'src/index.ts')));
  host.registerHandler('git_workspace_commit_diff', (args) => {
    const request = args.request as { path?: string } | undefined;
    return patch(rootOf(args), request?.path ?? 'src/index.ts');
  });
  host.registerHandler('git_workspace_history', (args) => {
    const { snapshot } = stateAt(rootOf(args));
    const request = args.request as { skip?: number; limit?: number; expectedHead?: string | null } | undefined;
    if (request?.expectedHead && request.expectedHead !== snapshot.head)
      fault('repository_changed', 'Refresh history before continuing.');
    const skip = Math.max(0, request?.skip ?? 0),
      limit = Math.min(100, Math.max(1, request?.limit ?? 30));
    return {
      commits: snapshot.commits.slice(skip, skip + limit).map((commit) => ({ ...commit, parents: [] })),
      hasMore: snapshot.commits.length > skip + limit,
      head: snapshot.head,
    } satisfies GitHistoryPage;
  });
  host.registerHandler('git_workspace_compare', (args) => {
    const { snapshot } = stateAt(rootOf(args));
    return {
      baseOid: 'b'.repeat(40),
      headOid: snapshot.head ?? 'a'.repeat(40),
      mergeBase: 'b'.repeat(40),
      files: snapshot.files.map(change),
    } satisfies GitBranchComparison;
  });
  host.registerHandler('git_workspace_action', (args) => {
    const root = rootOf(args),
      state = stateAt(root),
      snapshot = state.snapshot;
    const action = args.action as GitWorkspaceAction | undefined;
    if (!action?.kind) fault('invalid_input', 'Choose a source control action.');
    if (action.expectedRevision && action.expectedRevision !== snapshot.revision)
      fault('repository_changed', 'Refresh changes before continuing.');
    if (!snapshot.isRepository && action.kind !== 'initialize')
      fault('invalid_input', 'Initialize this folder first.');
    switch (action.kind) {
      case 'initialize':
        if (snapshot.isRepository) fault('invalid_input', 'This folder is already a repository.');
        Object.assign(snapshot, {
          isRepository: true,
          hasRemote: false,
          branch: 'main',
          head: null,
          upstream: null,
        });
        snapshot.branches = [{ name: 'main', current: true, remote: false }];
        break;
      case 'stage':
      case 'unstage':
      case 'discard': {
        if (
          !Array.isArray(action.paths) ||
          !action.paths.length ||
          action.paths.some((path) => !snapshot.files.some((file) => file.path === path))
        )
          fault('invalid_input', 'Choose existing changed files.');
        const selected = snapshot.files.filter((file) => action.paths.includes(file.path));
        if (
          action.kind === 'discard' &&
          selected.some((file) => file.indexStatus === '?' || file.worktreeStatus === '?')
        )
          fault('invalid_input', 'Untracked files need an explicit file deletion fixture.');
        for (const file of selected) {
          if (action.kind === 'stage' && !file.worktreeStatus.trim()) continue;
          if (action.kind === 'unstage' && !file.indexStatus.trim()) continue;
          if (action.kind === 'stage') {
            file.indexStatus = ['?', 'A'].includes(file.worktreeStatus)
              ? 'A'
              : file.worktreeStatus === 'U'
                ? 'M'
                : file.worktreeStatus;
            file.worktreeStatus = ' ';
          } else if (action.kind === 'unstage') {
            file.worktreeStatus = file.indexStatus === 'A' ? '?' : file.indexStatus;
            file.indexStatus = ' ';
          } else {
            file.worktreeStatus = ' ';
          }
        }
        snapshot.files = snapshot.files.filter((file) => file.indexStatus.trim() || file.worktreeStatus.trim());
        break;
      }
      case 'commit':
        if (!action.message?.trim() || !snapshot.files.some((file) => ![' ', '?', ''].includes(file.indexStatus)))
          fault('invalid_input', 'Stage changes and enter a commit message.');
        snapshot.head = (state.sequence + 1).toString(16).padStart(40, '0');
        snapshot.commits.unshift({
          oid: snapshot.head,
          subject: action.message,
          author: 'Exec fixture author',
          date: new Date(host.state.nowMs).toISOString(),
        });
        snapshot.files = snapshot.files
          .filter((file) => file.worktreeStatus.trim())
          .map((file) => ({ ...file, indexStatus: ' ' }));
        snapshot.ahead += 1;
        break;
      case 'fetch':
      case 'pull':
      case 'push':
        if (!snapshot.hasRemote) fault('remote_required', 'Configure a remote fixture first.');
        if (action.kind === 'pull') snapshot.behind = 0;
        if (action.kind === 'push') {
          snapshot.ahead = 0;
          snapshot.upstream = `origin/${snapshot.branch ?? 'main'}`;
        }
        break;
      case 'switchBranch':
      case 'createBranch':
      case 'renameBranch': {
        if (!action.branch || action.branch.startsWith('-') || /\s/.test(action.branch))
          fault('invalid_input', 'Enter a valid branch.');
        const existing = snapshot.branches.some((branch) => branch.name === action.branch);
        if ((action.kind === 'switchBranch') !== existing)
          fault('invalid_input', 'Choose a valid existing or new branch.');
        if (action.kind === 'renameBranch')
          snapshot.branches = snapshot.branches.filter((branch) => branch.name !== snapshot.branch);
        if (!existing)
          snapshot.branches.push({
            name: action.branch,
            current: false,
            remote: false,
          });
        snapshot.branch = action.branch;
        snapshot.branches = snapshot.branches.map((branch) => ({
          ...branch,
          current: branch.name === action.branch,
        }));
        break;
      }
      default:
        return unsupported();
    }
    touch(root, state);
    return undefined;
  });
  registerHostedSourceControlHandlers(host, rootOf, (root) => stateAt(root).hosted);
}
