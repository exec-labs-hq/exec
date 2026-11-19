import type { PrCollection, PrPage, PullRequestSnapshot } from '../../ui/platform/tauri/git/pull-request-types.js';
import type { PlaywrightTauriHost } from './tauri-host.js';
import type { SourceControlFixture } from './source-control-handlers.js';

const emptyPage: PrPage = { items: [], pageInfo: { hasNextPage: false, endCursor: null } };
const unsupported = (): never => {
  throw {
    code: 'fixture_unsupported',
    message: 'Configure an explicit source control fixture for this action.',
    retryable: false,
  };
};

export function registerHostedSourceControlHandlers(
  host: PlaywrightTauriHost,
  rootOf: (args: Record<string, unknown>) => string,
  fixtureAt: (root: string) => SourceControlFixture,
): void {
  const { workspace } = host.state;
  host.registerHandler('git_pr_snapshot', (args) => {
    const root = rootOf(args),
      fixture = fixtureAt(root);
    const repository = workspace.repositories.find(
      (repo) =>
        repo.path === root ||
        workspace.threads.some((thread) => thread.worktreePath === root && thread.repositoryId === repo.id),
    );
    const result = structuredClone(
      fixture.pullRequest ??
        ({
          repository: `exec/${repository?.name ?? 'repository'}`,
          defaultBranch: repository?.baseBranch ?? 'main',
          pullRequest: null,
        } satisfies PullRequestSnapshot),
    );
    const provider = result.provider ?? 'github';
    const webBase = result.webBase ?? `https://github.com/${result.repository}`;
    const repositoryKey = result.repositoryKey ?? `${provider}|${webBase}|${result.repository}`;
    return {
      ...result,
      provider,
      webBase,
      repositoryKey,
      pullRequest: result.pullRequest ? { ...result.pullRequest, provider, webBase, repositoryKey } : null,
    };
  });
  host.registerHandler('git_pr_list', (args) => structuredClone(fixtureAt(rootOf(args)).catalog ?? emptyPage));
  host.registerHandler('git_pr_page', (args) => {
    const request = args.request as { collection?: PrCollection } | undefined;
    return structuredClone((request?.collection && fixtureAt(rootOf(args)).pages?.[request.collection]) || emptyPage);
  });
  host.registerHandler('git_pr_file_patch', (args) => {
    const request = args.request as { path?: string } | undefined;
    return structuredClone(
      (request?.path && fixtureAt(rootOf(args)).patches?.[request.path]) || {
        patch: '',
        tooLarge: true,
      },
    );
  });
  host.registerHandler('git_pr_check_log', (args) => {
    const request = args.request as { runId?: number } | undefined;
    return structuredClone(
      (request?.runId && fixtureAt(rootOf(args)).logs?.[request.runId]) || {
        text: 'No failed-check log is configured for this fixture.',
        truncated: false,
      },
    );
  });
  host.registerHandler('git_pr_action', unsupported);
  host.registerHandler('git_pr_advanced_action', unsupported);
}
