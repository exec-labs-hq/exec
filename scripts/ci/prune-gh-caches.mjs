#!/usr/bin/env node
/**
 * GitHub Actions cache cleanup CLI backed by cache-eviction-plan.mjs.
 */
import { appendFile } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import {
  formatSummaryMarkdown,
  parsePullRequestRef,
  planCacheEvictions,
} from './cache-eviction-plan.mjs';

export * from './cache-eviction-plan.mjs';

async function githubRequest(url, { token, method = 'GET', fetchImpl = fetch }) {
  const response = await fetchImpl(url, {
    method,
    signal: AbortSignal.timeout(15_000),
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'exec-ci-cache-cleanup',
    },
  });
  if (method === 'DELETE' && response.status === 404) return { status: 404, body: null };
  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`GitHub API ${method} ${url} failed (${response.status}): ${detail}`);
  }
  if (response.status === 204) return { status: 204, body: null };
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

async function fetchAllPages(baseUrl, itemsKey, options) {
  const items = [];
  for (let page = 1; page <= 50; page += 1) {
    const separator = baseUrl.includes('?') ? '&' : '?';
    const { body } = await githubRequest(`${baseUrl}${separator}per_page=100&page=${page}`, options);
    const batch = Array.isArray(body) ? body : body?.[itemsKey] ?? [];
    items.push(...batch);
    if (batch.length < 100) break;
  }
  return items;
}

function parseArgs(argv) {
  const parsed = {
    repo: process.env.GITHUB_REPOSITORY || '',
    defaultBranch: process.env.DEFAULT_BRANCH || 'main',
    targetPrNumber: process.env.PR_NUMBER ? Number(process.env.PR_NUMBER) : null,
    dryRun: false,
    protectRelease: true,
    maxTotalGb: Number(process.env.MAX_TOTAL_GB || 8),
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') parsed.dryRun = true;
    else if (arg === '--no-protect-release') parsed.protectRelease = false;
    else if (arg === '--repo') parsed.repo = argv[++i] ?? parsed.repo;
    else if (arg === '--default-branch') parsed.defaultBranch = argv[++i] ?? parsed.defaultBranch;
    else if (arg === '--pr') parsed.targetPrNumber = Number(argv[++i]);
    else if (arg === '--max-total-gb') parsed.maxTotalGb = Number(argv[++i]);
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (!parsed.repo || !parsed.repo.includes('/')) throw new Error('Expected --repo owner/name or GITHUB_REPOSITORY.');
  if (!Number.isFinite(parsed.maxTotalGb) || parsed.maxTotalGb <= 0) throw new Error('--max-total-gb must be positive.');
  if (parsed.targetPrNumber !== null && !Number.isInteger(parsed.targetPrNumber)) throw new Error('--pr must be an integer.');
  return parsed;
}

export async function runCli(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  if (!token) throw new Error('GH_TOKEN or GITHUB_TOKEN is required.');

  const caches = await fetchAllPages(`https://api.github.com/repos/${args.repo}/actions/caches`, 'actions_caches', { token });
  const hasPrCaches = caches.some((c) => parsePullRequestRef(c.ref) !== null);
  let openPullRequests = null;
  if (hasPrCaches) {
    const prs = await fetchAllPages(`https://api.github.com/repos/${args.repo}/pulls?state=open`, null, { token });
    openPullRequests = new Set(prs.map((pr) => Number(pr.number)));
  }

  const plan = planCacheEvictions(caches, {
    defaultBranch: args.defaultBranch,
    openPullRequests,
    targetPrNumber: args.targetPrNumber,
    maxTotalBytes: Math.round(args.maxTotalGb * 1024 * 1024 * 1024),
    protectRelease: args.protectRelease,
  });

  const deletedIds = [];
  const failedDeletes = [];
  if (!args.dryRun) {
    for (const item of plan.deletions) {
      try {
        await githubRequest(`https://api.github.com/repos/${args.repo}/actions/caches/${item.id}`, { token, method: 'DELETE' });
        deletedIds.push(item.id);
      } catch (error) {
        failedDeletes.push({ id: item.id, message: error instanceof Error ? error.message : String(error) });
      }
    }
  }

  const markdown = formatSummaryMarkdown(plan, { dryRun: args.dryRun, deletedIds, failedDeletes });
  process.stdout.write(markdown);
  if (process.env.GITHUB_STEP_SUMMARY) {
    await appendFile(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`, 'utf8');
  }
  if (failedDeletes.length > 0) {
    throw new Error(`Failed deleting ${failedDeletes.length} cache(s): ${failedDeletes.map((f) => `${f.id} (${f.message})`).join('; ')}`);
  }
}

const isEntrypoint = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  runCli().catch((error) => {
    process.stderr.write(`prune-gh-caches: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
