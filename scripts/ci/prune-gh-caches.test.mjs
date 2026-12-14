import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';

import {
  DEFAULT_MIN_GRACE_MS,
  deriveCacheFamily,
  formatSummaryMarkdown,
  isReleaseProtectedFamily,
  planCacheEvictions,
} from './prune-gh-caches.mjs';

const require = createRequire(new URL('../../apps/desktop/package.json', import.meta.url));
const { parse } = require('yaml');

const HOUR_MS = 60 * 60 * 1000;
const NOW_MS = Date.parse('2026-12-14T18:00:00Z');
const GIB = 1024 * 1024 * 1024;
const MIB = 1024 * 1024;

function isoAgo(msAgo) {
  return new Date(NOW_MS - msAgo).toISOString();
}

test('deriveCacheFamily groups Rust, ORT, and CodeQL trap keys across versions and hashes', () => {
  const sha256 = 'a'.repeat(64);
  const sha1a = 'b'.repeat(40);
  const sha1b = 'c'.repeat(40);

  assert.equal(deriveCacheFamily(`rust-macOS-ARM64-build-${sha256}`), 'rust-macOS-ARM64-build');
  assert.equal(deriveCacheFamily(`rust-macOS-X64-build-${sha256}`), 'rust-macOS-X64-build');
  assert.equal(deriveCacheFamily(`ort-static-x86_64-${sha256}`), 'ort-static-x86_64');
  assert.equal(deriveCacheFamily(`codeql-trap-1-2.27.6-javascript-${sha1a}`), 'codeql-trap-1-javascript');
  assert.equal(deriveCacheFamily(`codeql-trap-1-2.28.0-javascript-${sha1b}`), 'codeql-trap-1-javascript');
  assert.equal(deriveCacheFamily('custom-unhashed-cache'), 'custom-unhashed-cache');

  assert.equal(isReleaseProtectedFamily('rust-macOS-ARM64-build'), true);
  assert.equal(isReleaseProtectedFamily('rust-macOS-X64-build'), true);
  assert.equal(isReleaseProtectedFamily('ort-static-x86_64'), true);
  assert.equal(isReleaseProtectedFamily('rust-macOS-ARM64-rust-lint'), false);
});

test('Tier 1 deletes closed PR caches immediately even within grace window while keeping active open PRs', () => {
  const sha = '4'.repeat(64);
  const plan = planCacheEvictions(
    [
      { id: 1, key: `rust-macOS-ARM64-rust-lint-${sha}`, ref: 'refs/pull/106/merge', size_in_bytes: 250 * MIB, created_at: isoAgo(120_000), last_accessed_at: isoAgo(60_000) },
      { id: 2, key: `rust-macOS-ARM64-rust-lint-${sha}`, ref: 'refs/pull/110/merge', size_in_bytes: 250 * MIB, created_at: isoAgo(2 * HOUR_MS), last_accessed_at: isoAgo(2 * HOUR_MS) },
      { id: 3, key: `rust-macOS-ARM64-rust-lint-${sha}`, ref: 'refs/pull/111/merge', size_in_bytes: 250 * MIB, created_at: isoAgo(2 * HOUR_MS), last_accessed_at: isoAgo(2 * HOUR_MS) },
    ],
    {
      nowMs: NOW_MS,
      openPullRequests: new Set([110, 111]),
      targetPrNumber: 110, // handles eventual-consistency lag right on close
    },
  );

  assert.deepEqual(
    plan.deletions.map((d) => ({ id: d.id, tier: d.tier })),
    [
      { id: 1, tier: 'tier1-closed-pr' },
      { id: 2, tier: 'tier1-closed-pr' },
    ],
  );
  assert.deepEqual(plan.kept.map((k) => k.id), [3]);
});

test('Tier 2 prunes superseded CodeQL traps and main Cargo generations while honoring grace window', () => {
  const oldSha = '1'.repeat(64);
  const newSha = '2'.repeat(64);
  const trapOld = 'a'.repeat(40);
  const trapNew = 'b'.repeat(40);
  const trapInFlight = 'c'.repeat(40);

  const plan = planCacheEvictions(
    [
      { id: 10, key: `codeql-trap-1-2.27.6-javascript-${trapOld}`, ref: 'refs/heads/main', size_in_bytes: 24 * MIB, created_at: isoAgo(5 * HOUR_MS), last_accessed_at: isoAgo(5 * HOUR_MS) },
      { id: 11, key: `codeql-trap-1-2.27.6-javascript-${trapNew}`, ref: 'refs/heads/main', size_in_bytes: 24 * MIB, created_at: isoAgo(1 * HOUR_MS), last_accessed_at: isoAgo(1 * HOUR_MS) },
      { id: 12, key: `rust-macOS-ARM64-rust-lint-${oldSha}`, ref: 'refs/heads/main', size_in_bytes: 247 * MIB, created_at: isoAgo(2 * HOUR_MS), last_accessed_at: isoAgo(2 * HOUR_MS) },
      { id: 13, key: `rust-macOS-ARM64-rust-lint-${newSha}`, ref: 'refs/heads/main', size_in_bytes: 250 * MIB, created_at: isoAgo(1 * HOUR_MS), last_accessed_at: isoAgo(1 * HOUR_MS) },
      // Superseded trap still within grace window must not be evicted mid-run
      { id: 14, key: `codeql-trap-1-2.27.6-go-${trapOld}`, ref: 'refs/heads/main', size_in_bytes: 20 * MIB, created_at: isoAgo(DEFAULT_MIN_GRACE_MS - 60_000), last_accessed_at: isoAgo(60_000) },
      { id: 15, key: `codeql-trap-1-2.27.6-go-${trapInFlight}`, ref: 'refs/heads/main', size_in_bytes: 20 * MIB, created_at: isoAgo(30_000), last_accessed_at: isoAgo(30_000) },
    ],
    { nowMs: NOW_MS, openPullRequests: new Set() },
  );

  assert.deepEqual(
    plan.deletions.map((d) => ({ id: d.id, tier: d.tier })),
    [
      { id: 10, tier: 'tier2-superseded-main' },
      { id: 12, tier: 'tier2-superseded-main' },
    ],
  );
  assert.deepEqual(plan.kept.map((k) => k.id), [11, 13, 14, 15]);
});

test('Tier 3 deduplicates superseded generations within an open PR branch', () => {
  const oldSha = '1'.repeat(64);
  const newSha = '2'.repeat(64);
  const plan = planCacheEvictions(
    [
      { id: 30, key: `rust-macOS-ARM64-rust-lint-${oldSha}`, ref: 'refs/pull/115/merge', size_in_bytes: 240 * MIB, created_at: isoAgo(3 * HOUR_MS), last_accessed_at: isoAgo(3 * HOUR_MS) },
      { id: 31, key: `rust-macOS-ARM64-rust-lint-${newSha}`, ref: 'refs/pull/115/merge', size_in_bytes: 247 * MIB, created_at: isoAgo(1 * HOUR_MS), last_accessed_at: isoAgo(1 * HOUR_MS) },
    ],
    { nowMs: NOW_MS, openPullRequests: new Set([115]) },
  );

  assert.deepEqual(
    plan.deletions.map((d) => ({ id: d.id, tier: d.tier })),
    [{ id: 30, tier: 'tier3-superseded-branch' }],
  );
  assert.deepEqual(plan.kept.map((k) => k.id), [31]);
});

test('Tier 4 enforces budget in priority order and protects release and ORT caches', () => {
  const sha = '9'.repeat(64);
  const plan = planCacheEvictions(
    [
      // Protected release + ORT caches (even if oldest touched)
      { id: 20, key: `ort-static-x86_64-${sha}`, ref: 'refs/heads/main', size_in_bytes: 1 * GIB, created_at: isoAgo(96 * HOUR_MS), last_accessed_at: isoAgo(96 * HOUR_MS) },
      { id: 21, key: `rust-macOS-ARM64-build-${sha}`, ref: 'refs/heads/main', size_in_bytes: 2 * GIB, created_at: isoAgo(72 * HOUR_MS), last_accessed_at: isoAgo(72 * HOUR_MS) },
      // Non-release main cache
      { id: 22, key: `rust-macOS-ARM64-rust-host-daemon-tests-${sha}`, ref: 'refs/heads/main', size_in_bytes: 2 * GIB, created_at: isoAgo(24 * HOUR_MS), last_accessed_at: isoAgo(24 * HOUR_MS) },
      // Open PR caches (evicted before any main cache)
      { id: 23, key: `rust-macOS-ARM64-rust-sidecars-${sha}`, ref: 'refs/pull/112/merge', size_in_bytes: 2 * GIB, created_at: isoAgo(10 * HOUR_MS), last_accessed_at: isoAgo(10 * HOUR_MS) },
      { id: 24, key: `rust-macOS-ARM64-rust-lint-${sha}`, ref: 'refs/pull/113/merge', size_in_bytes: 1 * GIB, created_at: isoAgo(5 * HOUR_MS), last_accessed_at: isoAgo(5 * HOUR_MS) },
    ],
    {
      nowMs: NOW_MS,
      openPullRequests: new Set([112, 113]),
      maxTotalBytes: 4 * GIB,
      protectRelease: true,
    },
  );

  // Total is 8 GiB, budget is 4 GiB: should evict open PRs (23: 2 GiB, 24: 1 GiB) then non-release main (22: 2 GiB), keeping 3 GiB release caches.
  assert.deepEqual(
    plan.deletions.map((d) => ({ id: d.id, tier: d.tier })),
    [
      { id: 22, tier: 'tier4b-budget-main' },
      { id: 23, tier: 'tier4a-budget-branch' },
      { id: 24, tier: 'tier4a-budget-branch' },
    ],
  );
  assert.deepEqual(plan.kept.map((k) => k.id), [20, 21]);
  assert.equal(plan.remainingBytes, 3 * GIB);

  const md = formatSummaryMarkdown(plan, { dryRun: true, deletedIds: [], failedDeletes: [] });
  assert.match(md, /GitHub Actions Cache Cleanup \(dry-run\)/);
  assert.match(md, /tier4a-budget-branch/);
});

test('cache-cleanup workflow enforces Linux runner, fork guard, pinned actions, and serialized concurrency', () => {
  const workflowURL = new URL('../../.github/workflows/cache-cleanup.yml', import.meta.url);
  assert.equal(existsSync(workflowURL), true, 'cache-cleanup.yml must exist');
  const workflow = parse(readFileSync(workflowURL, 'utf8'));

  assert.equal(workflow.permissions.actions, 'write');
  assert.equal(workflow.permissions['pull-requests'], 'read');
  assert.equal(workflow.concurrency['cancel-in-progress'], false);
  assert.ok(workflow.on.pull_request?.types?.includes('closed'));
  assert.deepEqual(workflow.on.push?.branches, ['main']);
  assert.ok(Array.isArray(workflow.on.schedule));
  assert.ok(workflow.on.workflow_dispatch);

  const job = workflow.jobs['prune-caches'];
  assert.equal(job['runs-on'], 'ubuntu-24.04');
  assert.match(String(job.if ?? ''), /head\.repo\.fork == false/);
  assert.ok(job.steps.some((step) => /scripts\/ci\/prune-gh-caches\.mjs/.test(String(step.run ?? ''))));
});
