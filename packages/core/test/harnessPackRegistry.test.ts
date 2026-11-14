/**
 * The pack gate.
 *
 * Feature: `planning/features/2026-07-30-harness-host.md` (T4).
 *
 * The gate's job is to make enabling a pack a deliberate act. The failure it
 * prevents is a half-finished integration reaching a user because nobody
 * remembered it was compiled in.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import {
  HARNESS_PACKS_ENV,
  PACK_REGISTRATIONS,
  loadPacks,
  selectPacks,
  type PackRegistration,
} from '../src/harness-host/registry.js';
import type { HarnessAdapter } from '../src/harness-host/adapter.js';

function fakePack(harnessId: string, stage: 'stable' | 'development'): PackRegistration {
  return {
    harnessId,
    stage,
    installationUrl: `https://example.com/${harnessId}`,
    create: () => ({ harnessId, adapterVersion: `${harnessId}/test` }) as unknown as HarnessAdapter,
  };
}

const REGISTRY: PackRegistration[] = [
  fakePack('codex', 'development'),
  fakePack('pi', 'development'),
  fakePack('settled', 'stable'),
];

const ids = (packs: PackRegistration[]): string[] => packs.map((pack) => pack.harnessId);

/** The default must be the safe one: nothing unfinished is exposed by accident. */
test('an unset gate enables only stable packs', () => {
  assert.deepEqual(ids(selectPacks(REGISTRY, undefined).enabled), ['settled']);
  assert.deepEqual(ids(selectPacks(REGISTRY, '').enabled), ['settled']);
  assert.deepEqual(ids(selectPacks(REGISTRY, '   ').enabled), ['settled']);
});

test('a named pack is enabled even while it is in development', () => {
  assert.deepEqual(ids(selectPacks(REGISTRY, 'codex').enabled), ['codex']);
});

test('several packs can be named, with surrounding whitespace tolerated', () => {
  assert.deepEqual(ids(selectPacks(REGISTRY, ' codex , pi ').enabled), ['codex', 'pi']);
});

test('all enables every compiled pack', () => {
  assert.deepEqual(ids(selectPacks(REGISTRY, 'all').enabled), ['codex', 'pi', 'settled']);
});

/**
 * A typo would otherwise present as "that agent is not installed", sending someone
 * to debug a vendor install instead of an environment variable.
 */
test('an unknown pack name is reported rather than silently ignored', () => {
  const { enabled, unknown } = selectPacks(REGISTRY, 'codex,codexx');

  assert.deepEqual(ids(enabled), ['codex']);
  assert.deepEqual(unknown, ['codexx']);
});

test('naming a pack that is not compiled in yields no adapters and one warning', () => {
  const { adapters, unknown } = loadPacks(() => {}, REGISTRY, 'claude_code');

  assert.deepEqual(adapters, []);
  assert.deepEqual(unknown, ['claude_code']);
});

test('an unselected pack is never constructed', () => {
  let constructed = 0;
  const counting: PackRegistration[] = [
    {
      harnessId: 'expensive',
      stage: 'development',
      installationUrl: 'https://example.com/expensive',
      create: () => {
        constructed += 1;
        return { harnessId: 'expensive' } as unknown as HarnessAdapter;
      },
    },
  ];

  loadPacks(() => {}, counting, undefined);

  assert.equal(constructed, 0, 'a gated-off pack must cost nothing at boot');
});

test('the real registry exposes all 12 released managed harness packs by default', () => {
  const expectedIds = [
    'claude_code',
    'codex',
    'pi',
    'opencode',
    'copilot',
    'kimi_code',
    'grok_build',
    'antigravity_cli',
    'cursor',
    'muse_code',
    'hermes',
    'omp',
  ];

  assert.deepEqual(ids([...PACK_REGISTRATIONS]), expectedIds);
  for (const pack of PACK_REGISTRATIONS) {
    assert.equal(pack.stage, 'stable', `${pack.harnessId} must be stable`);
    if (pack.harnessId === 'pi') {
      assert.equal(pack.browserControl, 'unsupported');
    } else {
      assert.equal(pack.browserControl, 'supported', `${pack.harnessId} must support browser control`);
    }
    assert.match(pack.installationUrl, /^https:\/\//);
  }

  assert.deepEqual(
    ids(selectPacks(PACK_REGISTRATIONS, undefined).enabled),
    expectedIds,
    'the default gate exposes all 12 managed chat agents',
  );
  assert.deepEqual(
    ids(selectPacks(PACK_REGISTRATIONS, 'claude_code,pi').enabled),
    ['claude_code', 'pi'],
    `${HARNESS_PACKS_ENV}=claude_code,pi must enable only those packs`,
  );
  for (const id of expectedIds) {
    assert.deepEqual(
      ids(selectPacks(PACK_REGISTRATIONS, id).enabled),
      [id],
      `${HARNESS_PACKS_ENV}=${id} must select only that pack`,
    );
  }
});

test('a loaded adapter is wired to the event sink it was given', () => {
  const { adapters } = loadPacks(() => {}, PACK_REGISTRATIONS, 'codex');

  assert.equal(adapters.length, 1);
  assert.equal(adapters[0].harnessId, 'codex');
  assert.match(adapters[0].adapterVersion, /^codex-app-server\//);
});

/**
 * Every pack numbers a few events the vendor never names: a phase change, a
 * synthetic turn marker, a crash notice. The ledger deduplicates on event id for
 * the life of a conversation, so an id built from a session counter alone
 * repeats after every resume and the ledger drops the new event as a replay.
 * The per-open epoch is what keeps those ids unique across runs.
 */
test('no pack numbers an event id from a session counter alone', async () => {
  const { readdirSync, readFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const packsRoot = join(import.meta.dirname, '..', 'src', 'harness-host', 'packs');
  const offenders: string[] = [];
  for (const pack of readdirSync(packsRoot, { withFileTypes: true })) {
    if (!pack.isDirectory()) continue;
    const dir = join(packsRoot, pack.name);
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.ts')) continue;
      const source = readFileSync(join(dir, entry.name), 'utf8');
      for (const line of source.split('\n')) {
        if (!/\$\{[A-Za-z.]*eventCounter\}/.test(line)) continue;
        if (line.includes('eventEpoch')) continue;
        offenders.push(`${pack.name}/${entry.name}: ${line.trim()}`);
      }
    }
  }
  assert.deepEqual(offenders, []);
});
