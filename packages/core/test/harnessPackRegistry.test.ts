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

test('the real registry exposes every released harness pack by default', () => {
  const codex = PACK_REGISTRATIONS.find((pack) => pack.harnessId === 'codex');
  const pi = PACK_REGISTRATIONS.find((pack) => pack.harnessId === 'pi');
  const claude = PACK_REGISTRATIONS.find((pack) => pack.harnessId === 'claude_code');
  const antigravity = PACK_REGISTRATIONS.find((pack) => pack.harnessId === 'antigravity_cli');
  const commandCode = PACK_REGISTRATIONS.find((pack) => pack.harnessId === 'command_code');
  const copilot = PACK_REGISTRATIONS.find((pack) => pack.harnessId === 'copilot');
  const grokBuild = PACK_REGISTRATIONS.find((pack) => pack.harnessId === 'grok_build');
  const kimi = PACK_REGISTRATIONS.find((pack) => pack.harnessId === 'kimi_code');
  const opencode = PACK_REGISTRATIONS.find((pack) => pack.harnessId === 'opencode');

  assert.ok(codex, 'the Codex pack must be compiled in');
  assert.ok(pi, 'the Pi pack must be compiled in');
  assert.ok(claude, 'the Claude Agent pack must be compiled in');
  assert.ok(antigravity, 'the Antigravity CLI compatibility pack must be compiled in');
  assert.ok(commandCode, 'the Command Code compatibility pack must be compiled in');
  assert.ok(copilot, 'the GitHub Copilot ACP pack must be compiled in');
  assert.ok(grokBuild, 'the Grok Build ACP pack must be compiled in');
  assert.ok(kimi, 'the Kimi Code ACP pack must be compiled in');
  assert.ok(opencode, 'the OpenCode loopback-server pack must be compiled in');
  assert.equal(
    codex.stage,
    'stable',
    'Codex is stable once the workspace selector and Settings actions ship',
  );
  assert.equal(pi.stage, 'stable');
  assert.equal(claude.stage, 'stable');
  assert.equal(opencode.stage, 'stable');

  // Feature 2026-09-07-chat-and-terminal-agents: these five moved to the
  // Terminal agent experience. They stay compiled so saved conversations keep
  // rendering, but the default gate must not offer them as a new chat.
  for (const demoted of [antigravity, commandCode, copilot, grokBuild, kimi]) {
    assert.equal(
      demoted.stage,
      'development',
      `${demoted.harnessId} is a Terminal agent now and must not load as a chat pack`,
    );
  }

  assert.equal(pi.browserControl, 'unsupported', 'Pi does not support browser control');
  for (const pack of [codex, claude, opencode, antigravity, commandCode, copilot, grokBuild, kimi]) {
    assert.equal(pack.browserControl, 'supported', `${pack.harnessId} must support browser control`);
  }

  assert.deepEqual(
    ids(selectPacks(PACK_REGISTRATIONS, undefined).enabled),
    ['claude_code', 'codex', 'pi', 'opencode'],
    'the default gate exposes exactly the four chat agents',
  );
  assert.deepEqual(
    ids(selectPacks(PACK_REGISTRATIONS, 'kimi_code').enabled),
    ['kimi_code'],
    'a demoted pack stays compiled and reachable for transcript rendering',
  );
  assert.deepEqual(
    ids(selectPacks(PACK_REGISTRATIONS, 'codex').enabled),
    ['codex'],
    `${HARNESS_PACKS_ENV}=codex must enable it`,
  );
  assert.deepEqual(
    ids(selectPacks(PACK_REGISTRATIONS, 'claude_code,pi').enabled),
    ['claude_code', 'pi'],
    `${HARNESS_PACKS_ENV}=claude_code,pi must enable only those packs`,
  );
  assert.deepEqual(
    ids(selectPacks(PACK_REGISTRATIONS, 'antigravity_cli').enabled),
    ['antigravity_cli'],
    `${HARNESS_PACKS_ENV}=antigravity_cli must select only that released pack`,
  );
  assert.deepEqual(
    ids(selectPacks(PACK_REGISTRATIONS, 'command_code').enabled),
    ['command_code'],
    `${HARNESS_PACKS_ENV}=command_code must select only that released pack`,
  );
  assert.deepEqual(
    ids(selectPacks(PACK_REGISTRATIONS, 'copilot').enabled),
    ['copilot'],
    `${HARNESS_PACKS_ENV}=copilot must select only that released pack`,
  );
  assert.deepEqual(
    ids(selectPacks(PACK_REGISTRATIONS, 'grok_build').enabled),
    ['grok_build'],
    `${HARNESS_PACKS_ENV}=grok_build must select only that released pack`,
  );
  assert.deepEqual(
    ids(selectPacks(PACK_REGISTRATIONS, 'kimi_code').enabled),
    ['kimi_code'],
    `${HARNESS_PACKS_ENV}=kimi_code must select only that released pack`,
  );
  assert.deepEqual(
    ids(selectPacks(PACK_REGISTRATIONS, 'opencode').enabled),
    ['opencode'],
    `${HARNESS_PACKS_ENV}=opencode must select only that released pack`,
  );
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
    const file = join(packsRoot, pack.name, 'adapter.ts');
    let source: string;
    try {
      source = readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    for (const line of source.split('\n')) {
      if (!/\$\{[A-Za-z.]*eventCounter\}/.test(line)) continue;
      if (line.includes('eventEpoch')) continue;
      offenders.push(`${pack.name}: ${line.trim()}`);
    }
  }
  assert.deepEqual(offenders, []);
});
