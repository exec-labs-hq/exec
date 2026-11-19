import type {
  PrCheck,
  PrCollection,
  PrComment,
  PrFile,
  PrPage,
  PrReview,
  PrThread,
  PullRequest,
} from '../../../../platform/tauri/git/pull-request-types.js';

function appendUnique<T>(before: T[], added: T[], identity: (item: T) => string): T[] {
  const known = new Set(before.map(identity));
  return [
    ...before,
    ...added.filter((item) => {
      const key = identity(item);
      if (known.has(key)) return false;
      known.add(key);
      return true;
    }),
  ];
}
/** Page identity is checked by the owner hook before this pure append. */
export function appendPullRequestPage(
  pr: PullRequest,
  collection: PrCollection,
  page: PrPage,
  threadId?: string,
): PullRequest {
  if (collection === 'threadComments')
    return {
      ...pr,
      threads: pr.threads.map((thread) =>
        thread.id !== threadId
          ? thread
          : {
              ...thread,
              comments: appendUnique(thread.comments, page.items as PrComment[], (item) => item.id),
              pageInfo: page.pageInfo,
            },
      ),
    };
  const pageInfo = { ...pr.pageInfo, [collection]: page.pageInfo };
  switch (collection) {
    case 'comments':
      return { ...pr, pageInfo, comments: appendUnique(pr.comments, page.items as PrComment[], (item) => item.id) };
    case 'reviews':
      return { ...pr, pageInfo, reviews: appendUnique(pr.reviews, page.items as PrReview[], (item) => item.id) };
    case 'threads':
      return { ...pr, pageInfo, threads: appendUnique(pr.threads, page.items as PrThread[], (item) => item.id) };
    case 'checks':
      return {
        ...pr,
        pageInfo,
        checks: [
          ...pr.checks,
          ...(page.items as PrCheck[]).filter((item) => !item.id || !pr.checks.some((known) => known.id === item.id)),
        ],
      };
    case 'files':
      return { ...pr, pageInfo, files: appendUnique(pr.files, page.items as PrFile[], (item) => item.path) };
  }
}
