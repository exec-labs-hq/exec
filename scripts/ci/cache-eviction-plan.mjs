/**
 * Pure deterministic planner and formatter for GitHub Actions cache eviction.
 *
 * Tiered eviction order:
 *   1. Caches scoped to closed/merged PRs (`refs/pull/<n>/merge`)
 *   2. Superseded hash generations on the default branch (`refs/heads/<branch>`)
 *   3. Superseded hash generations on open PRs / feature branches
 *   4. Over-budget LRU eviction under `maxTotalBytes` (8.0 GiB default),
 *      protecting release-critical `main` caches (`rust-*-*-build`, `ort-static-*`).
 */

const CODEQL_TRAP_RE = /^(codeql-trap-\d+)-[^-]+-([^-]+)-[0-9a-f]{40,}$/u;
const HASH_SUFFIX_RE = /^(.+?)-(?:[0-9a-f]{40}|[0-9a-f]{64})(?:-[A-Za-z0-9_.-]+)?$/u;
const PR_REF_RE = /^refs\/pull\/(\d+)\/merge$/u;

export const DEFAULT_MAX_TOTAL_BYTES = 8 * 1024 * 1024 * 1024;
export const DEFAULT_MIN_GRACE_MS = 15 * 60 * 1000;

export function deriveCacheFamily(key) {
  const raw = String(key ?? '');
  const codeqlMatch = CODEQL_TRAP_RE.exec(raw);
  if (codeqlMatch) return `${codeqlMatch[1]}-${codeqlMatch[2]}`;
  const hashMatch = HASH_SUFFIX_RE.exec(raw);
  return hashMatch ? hashMatch[1] : raw;
}

export function parsePullRequestRef(ref) {
  const match = PR_REF_RE.exec(String(ref ?? ''));
  return match ? Number(match[1]) : null;
}

export function isReleaseProtectedFamily(family) {
  return /^ort-static-/u.test(family) || /^rust-.+-build$/u.test(family);
}

function parseTimestampMs(raw) {
  const ms = Date.parse(String(raw ?? ''));
  return Number.isFinite(ms) ? ms : 0;
}

function compareNewestFirst(left, right) {
  if (right.lastTouchedMs !== left.lastTouchedMs) return right.lastTouchedMs - left.lastTouchedMs;
  if (right.createdMs !== left.createdMs) return right.createdMs - left.createdMs;
  return Number(right.id) - Number(left.id);
}

function compareOldestFirst(left, right) {
  return -compareNewestFirst(left, right);
}

function normalizeCache(cache, { defaultRef, nowMs, minGraceMs }) {
  const ref = String(cache.ref ?? '');
  const family = deriveCacheFamily(cache.key);
  const prNumber = parsePullRequestRef(ref);
  const isMain = ref === defaultRef;
  const createdMs = parseTimestampMs(cache.created_at || cache.last_accessed_at);
  const lastTouchedMs = parseTimestampMs(cache.last_accessed_at || cache.created_at);
  const newestTouchMs = Math.max(createdMs, lastTouchedMs);
  return {
    id: cache.id,
    key: String(cache.key ?? ''),
    ref,
    sizeBytes: Number(cache.size_in_bytes ?? 0),
    family,
    prNumber,
    isMain,
    isReleaseCritical: isMain && isReleaseProtectedFamily(family),
    createdMs,
    lastTouchedMs,
    inGraceWindow: newestTouchMs > 0 && nowMs - newestTouchMs < minGraceMs,
  };
}

export function planCacheEvictions(rawCaches, options = {}) {
  const {
    defaultBranch = 'main',
    openPullRequests = null,
    targetPrNumber = null,
    nowMs = Date.now(),
    maxTotalBytes = DEFAULT_MAX_TOTAL_BYTES,
    minGraceMs = DEFAULT_MIN_GRACE_MS,
    keepMainFamilyCount = 1,
    keepCodeqlTrapCount = 1,
    keepBranchFamilyCount = 1,
    protectRelease = true,
  } = options;

  const defaultRef = `refs/heads/${defaultBranch}`;
  const normalized = rawCaches.map((c) => normalizeCache(c, { defaultRef, nowMs, minGraceMs }));
  const planned = new Map();
  const mark = (entry, tier, reason) => {
    if (!planned.has(entry.id)) planned.set(entry.id, { ...entry, tier, reason });
  };

  for (const entry of normalized) {
    if (entry.prNumber === null) continue;
    if (targetPrNumber !== null && entry.prNumber === Number(targetPrNumber)) {
      mark(entry, 'tier1-closed-pr', `PR #${entry.prNumber} closed`);
    } else if (openPullRequests instanceof Set && !openPullRequests.has(entry.prNumber)) {
      mark(entry, 'tier1-closed-pr', `PR #${entry.prNumber} not open`);
    }
  }

  const pruneSuperseded = (entries, tier, keepResolver, reasonLabel) => {
    const groups = new Map();
    for (const entry of entries) {
      if (planned.has(entry.id)) continue;
      const groupKey = `${entry.ref}\0${entry.family}`;
      if (!groups.has(groupKey)) groups.set(groupKey, []);
      groups.get(groupKey).push(entry);
    }
    for (const group of groups.values()) {
      group.sort(compareNewestFirst);
      const keepCount = keepResolver(group[0]);
      for (const candidate of group.slice(keepCount)) {
        if (!candidate.inGraceWindow) mark(candidate, tier, reasonLabel);
      }
    }
  };

  pruneSuperseded(
    normalized.filter((entry) => entry.isMain),
    'tier2-superseded-main',
    (first) => (/^codeql-trap-/u.test(first.family) ? keepCodeqlTrapCount : keepMainFamilyCount),
    'superseded main generation',
  );
  pruneSuperseded(
    normalized.filter((entry) => !entry.isMain),
    'tier3-superseded-branch',
    () => keepBranchFamilyCount,
    'superseded branch generation',
  );

  const totalBytesBefore = normalized.reduce((sum, entry) => sum + entry.sizeBytes, 0);
  let remainingBytes = normalized.reduce(
    (sum, entry) => (planned.has(entry.id) ? sum : sum + entry.sizeBytes),
    0,
  );

  if (remainingBytes > maxTotalBytes) {
    const buckets = [
      ['tier4a-budget-branch', (entry) => !entry.isMain && !entry.inGraceWindow, 'over budget (branch cache LRU)'],
      ['tier4b-budget-main', (entry) => entry.isMain && !entry.isReleaseCritical && !entry.inGraceWindow, 'over budget (non-release main LRU)'],
    ];
    if (!protectRelease) {
      buckets.push(['tier4c-budget-release', (entry) => entry.isReleaseCritical && !entry.inGraceWindow, 'over budget (release cache LRU)']);
    }
    for (const [tier, predicate, reason] of buckets) {
      if (remainingBytes <= maxTotalBytes) break;
      const candidates = normalized
        .filter((entry) => !planned.has(entry.id) && predicate(entry))
        .sort(compareOldestFirst);
      for (const candidate of candidates) {
        if (remainingBytes <= maxTotalBytes) break;
        mark(candidate, tier, reason);
        remainingBytes -= candidate.sizeBytes;
      }
    }
  }

  const deletions = normalized
    .filter((entry) => planned.has(entry.id))
    .map((entry) => planned.get(entry.id));
  const kept = normalized.filter((entry) => !planned.has(entry.id));

  return {
    totalCount: normalized.length,
    totalBytesBefore,
    reclaimedBytes: deletions.reduce((sum, entry) => sum + entry.sizeBytes, 0),
    remainingBytes,
    maxTotalBytes,
    overBudgetAfterEviction: remainingBytes > maxTotalBytes,
    deletions,
    kept,
  };
}

export function formatMiB(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

export function formatSummaryMarkdown(plan, { dryRun, deletedIds, failedDeletes }) {
  const lines = [
    `### GitHub Actions Cache Cleanup (${dryRun ? 'dry-run' : 'applied'})`,
    '',
    `- **Before:** ${plan.totalCount} caches (${formatMiB(plan.totalBytesBefore)})`,
    `- **Planned deletions:** ${plan.deletions.length} caches (${formatMiB(plan.reclaimedBytes)})`,
    `- **After:** ${plan.kept.length} caches (${formatMiB(plan.remainingBytes)} / budget ${formatMiB(plan.maxTotalBytes)})`,
  ];
  if (!dryRun) lines.push(`- **Deleted:** ${deletedIds.length} succeeded, ${failedDeletes.length} failed`);
  if (plan.overBudgetAfterEviction) {
    lines.push('- **Warning:** Remaining caches still exceed target budget due to grace window or release-cache protection.');
  }
  if (plan.deletions.length > 0) {
    lines.push('', '| Tier | Ref | Size | Key |', '| :--- | :--- | ---: | :--- |');
    for (const item of plan.deletions) {
      lines.push(`| \`${item.tier}\` | \`${item.ref}\` | ${formatMiB(item.sizeBytes)} | \`${item.key}\` |`);
    }
  }
  return `${lines.join('\n')}\n`;
}
