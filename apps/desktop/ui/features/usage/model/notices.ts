import { formatTokens } from '../lib/format.js';
import type { UsageSummary } from './summarize.js';

function list(names: readonly string[]): string {
  return new Intl.ListFormat(undefined, { style: 'long', type: 'conjunction' }).format(names);
}

/**
 * The only caveats worth interrupting a reader for, each in one sentence:
 * history that could not be read, history that was read in part, and tokens
 * that are missing from the cost. A harness with no history is not a problem.
 */
export function usageNotices(summary: UsageSummary): string[] {
  const { failed, partial } = summary.notices;
  return [
    failed.length > 0 ? `Usage from ${list(failed)} couldn't be read.` : null,
    partial.length > 0 ? `Usage from ${list(partial)} was only partly read, so it may be low.` : null,
    summary.totals.unpricedTokens > 0
      ? `${formatTokens(summary.totals.unpricedTokens)} tokens are from models without a known price and aren't in the cost.`
      : null,
  ].filter((notice): notice is string => notice !== null);
}
