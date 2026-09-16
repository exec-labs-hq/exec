/**
 * Autosave policy and the navigation gate.
 *
 * The invariant under test is one sentence: a dirty draft never leaves the
 * screen unsettled. Everything here is a way for that to go wrong - a debounce
 * racing a flush, a conflict on disk, a write that outruns its bound.
 *
 * No React, no Tauri, no DOM. The part that can lose someone's typing should be
 * provable on its own.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  CONFLICT_COPY,
  MAX_FLUSH_PASSES,
  STILL_SAVING_COPY,
  createDraftWriter,
  type DraftWriter,
} from '../ui/features/plans/editor/hooks/plan-draft-writer.js';
import type { DraftState } from '../ui/features/plans/editor/model/plan-status.js';

const IDLE_MS = 20;
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** A write the test settles by hand, one call at a time. */
interface Deferred {
  body: string;
  resolve: (digest: string) => void;
  reject: (error: Error) => void;
}

interface Harness {
  writer: DraftWriter;
  writes: Array<{ body: string; expectedDigest: string | null }>;
  states: DraftState[];
  bodies: string[];
}

function harness(
  write: (body: string, expectedDigest: string | null) => Promise<string>,
  options?: { flushTimeoutMs?: number; savedVisibleMs?: number },
): Harness {
  const writes: Array<{ body: string; expectedDigest: string | null }> = [];
  const states: DraftState[] = [];
  const bodies: string[] = [];
  const writer = createDraftWriter(
    {
      write: (body, expectedDigest) => {
        writes.push({ body, expectedDigest });
        return write(body, expectedDigest);
      },
      onState: (state) => states.push(state),
      onBody: (body) => bodies.push(body),
    },
    {
      idleMs: IDLE_MS,
      savedVisibleMs: options?.savedVisibleMs ?? 10_000,
      flushTimeoutMs: options?.flushTimeoutMs ?? 200,
    },
  );
  writer.seed('# Ledger\n', 'digest_0');
  return { writer, writes, states, bodies };
}

const ok = (digest: string) => async (): Promise<string> => digest;

/**
 * A write port the test drives explicitly, plus a `settle` that drains however
 * many writes the writer decides to issue. The count is the writer's business,
 * not the test's, so the test must not assume it is one.
 */
function deferredPort(): {
  write: (body: string, expectedDigest: string | null) => Promise<string>;
  pending: Deferred[];
  settleAll: (prefix?: string) => Promise<void>;
} {
  const pending: Deferred[] = [];
  return {
    write: (body) =>
      new Promise<string>((resolve, reject) => {
        pending.push({ body, resolve, reject });
      }),
    pending,
    settleAll: async (prefix = 'digest') => {
      let index = 0;
      while (index < pending.length) {
        pending[index]!.resolve(`${prefix}_${index + 1}`);
        index += 1;
        // Let the writer decide whether it needs another pass.
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    },
  };
}

test('an edit writes only after typing pauses', async () => {
  const { writer, writes, states } = harness(ok('digest_1'));

  writer.edit('# Ledger\nA');
  writer.edit('# Ledger\nAB');
  writer.edit('# Ledger\nABC');
  assert.equal(writes.length, 0, 'no write while the person is still typing');

  await sleep(IDLE_MS * 3);
  assert.deepEqual(writes, [{ body: '# Ledger\nABC', expectedDigest: 'digest_0' }]);
  assert.equal(states.at(-1)?.kind, 'saved');
  writer.dispose();
});

test('the saved notice goes quiet on its own', async () => {
  const { writer, states } = harness(ok('digest_1'), { savedVisibleMs: 20 });
  writer.edit('# Ledger\nA');
  await sleep(IDLE_MS * 5);
  assert.equal(states.at(-1)?.kind, 'clean', 'the slot does not hold Saved forever');
  writer.dispose();
});

test('concurrent flushes issue exactly one write', async () => {
  let release: (digest: string) => void = () => undefined;
  const { writer, writes } = harness(() => new Promise<string>((resolve) => { release = resolve; }));

  writer.edit('# Ledger\nEdited');
  const first = writer.flush();
  const second = writer.flush();
  const third = writer.flush();
  release('digest_1');

  assert.deepEqual(await Promise.all([first, second, third]), [
    { body: '# Ledger\nEdited', digest: 'digest_1' },
    { body: '# Ledger\nEdited', digest: 'digest_1' },
    { body: '# Ledger\nEdited', digest: 'digest_1' },
  ]);
  assert.equal(writes.length, 1, 'later callers awaited the first write');
  writer.dispose();
});

test('a debounce firing during a flush does not produce a second write', async () => {
  let release: (digest: string) => void = () => undefined;
  const { writer, writes } = harness(() => new Promise<string>((resolve) => { release = resolve; }));

  writer.edit('# Ledger\nEdited');
  const flushed = writer.flush();
  await sleep(IDLE_MS * 3); // the armed debounce would have fired by now
  release('digest_1');
  await flushed;

  assert.equal(writes.length, 1);
  writer.dispose();
});

test('navigation waits for the pending write, then proceeds', async () => {
  const { writer, writes } = harness(ok('digest_1'));
  writer.edit('# Ledger\nUnsaved');

  assert.equal(await writer.requestLeave(), true);
  assert.deepEqual(writes, [{ body: '# Ledger\nUnsaved', expectedDigest: 'digest_0' }]);
  assert.equal(writer.isDirty(), false);
  writer.dispose();
});

test('navigation is cancelled when the write conflicts', async () => {
  const { writer, states } = harness(async () => {
    throw new Error('The plan changed on disk.');
  });
  writer.edit('# Ledger\nPrecious');

  assert.equal(await writer.requestLeave(), false, 'the person must not be moved');
  assert.equal(writer.isDirty(), true, 'the text is still unsaved, and still theirs');
  assert.equal(states.at(-1)?.kind, 'conflict');
  writer.dispose();
});

test('navigation is cancelled when the write outruns its bound', async () => {
  // A write that never settles: the gate must not hang and must not proceed.
  const { writer, states } = harness(() => new Promise<string>(() => undefined), {
    flushTimeoutMs: 30,
  });
  writer.edit('# Ledger\nUnsaved');

  assert.equal(await writer.requestLeave(), false);
  const last = states.at(-1);
  assert.equal(last?.kind, 'conflict');
  // A write that outran its bound has not conflicted with anything on disk, so
  // it must not say it did. Two different problems need two different answers.
  assert.equal(last?.kind === 'conflict' && last.message, STILL_SAVING_COPY);
  writer.dispose();
});

test('a flush that cannot catch up gives up rather than looping forever', async () => {
  // Someone typing without pause keeps the draft dirty. The drain must be
  // bounded: an unbounded loop inside a navigation gate is a hang, not a save.
  let writes = 0;
  const { writer, states } = harness(async () => {
    writes += 1;
    // Every write is immediately outdated by the next keystroke.
    writer.edit(`# Ledger\n${'x'.repeat(writes + 1)}`);
    return `digest_${writes}`;
  });

  writer.edit('# Ledger\nx');
  const result = await writer.flush();

  assert.equal(result, null, 'the flush reports that it did not settle');
  assert.equal(writes, MAX_FLUSH_PASSES, 'and it stopped at its bound');
  // Still typing is not a failure, so it must not be dressed as one.
  assert.equal(states.at(-1)?.kind, 'dirty');
  assert.notEqual(states.at(-1)?.kind, 'conflict');
  writer.dispose();
});

test('a stale Saved notice never paints over a newer state', async () => {
  // The first write succeeds and arms a short-lived "Saved" notice. The second
  // never settles, so the draft stays unsaved while that timer expires.
  let call = 0;
  const { writer, states } = harness(
    async () => {
      call += 1;
      if (call === 1) return 'digest_1';
      return new Promise<string>(() => undefined);
    },
    { savedVisibleMs: 20 },
  );

  writer.edit('# Ledger\nFirst');
  await writer.flush();
  assert.equal(states.at(-1)?.kind, 'saved');

  writer.edit('# Ledger\nSecond');
  const afterEdit = states.length - 1;
  assert.equal(states[afterEdit]?.kind, 'dirty');

  // Long enough for the old Saved timer to fire if it was never cancelled.
  await sleep(60);

  const since = states.slice(afterEdit);
  assert.ok(
    !since.some((state) => state.kind === 'clean'),
    'an expired Saved timer must not report an unsaved draft as clean',
  );
  assert.equal(writer.isDirty(), true, 'and the draft really is still unsaved');
  writer.dispose();
});

test('a clean draft leaves immediately and writes nothing', async () => {
  const { writer, writes } = harness(ok('digest_1'));
  assert.equal(await writer.requestLeave(), true);
  assert.equal(writes.length, 0, 'nothing to save means nothing to write');
  writer.dispose();
});

test('a settled flush returns the exact durable body with its digest', async () => {
  const { writer } = harness(ok('digest_1'));
  writer.edit('# Ledger\nConfirmed bytes');

  assert.deepEqual(await writer.flush(), {
    body: '# Ledger\nConfirmed bytes',
    digest: 'digest_1',
  });
  writer.dispose();
});

test('typing during a write is drained by the same flush, newest last', async () => {
  const port = deferredPort();
  const { writer, writes, states } = harness(port.write);

  writer.edit('# Ledger\nFirst');
  const flushed = writer.flush();
  writer.edit('# Ledger\nFirst and second');
  await port.settleAll();
  await flushed;

  assert.equal(states.at(-1)?.kind, 'saved', 'the draft really is fully on disk');
  assert.equal(writer.isDirty(), false);
  assert.deepEqual(writes.map((entry) => entry.body), [
    '# Ledger\nFirst',
    '# Ledger\nFirst and second',
  ]);
  // Each write proves it read the bytes it intends to replace.
  assert.deepEqual(writes.map((entry) => entry.expectedDigest), ['digest_0', 'digest_1']);
  writer.dispose();
});

test('seeding after an agent append adopts disk state without writing it back', async () => {
  const { writer, writes } = harness(ok('digest_9'));
  writer.seed('# Ledger\n\n## Added by an agent\n', 'digest_agent');

  assert.equal(writes.length, 0, 'the bytes are already on disk');
  assert.equal(writer.isDirty(), false);
  assert.equal(writer.digest(), 'digest_agent');
  assert.equal(await writer.requestLeave(), true);
  assert.equal(writes.length, 0);
  writer.dispose();
});

test('a replace writes unconditionally and publishes the new body', async () => {
  const { writer, writes, bodies } = harness(ok('digest_restored'));

  assert.equal(await writer.replace('# Ledger\n', null, 'Could not restore.'), true);
  assert.deepEqual(writes, [{ body: '# Ledger\n', expectedDigest: null }]);
  assert.deepEqual(bodies, ['# Ledger\n'], 'the surface is told what it now shows');
  assert.equal(writer.digest(), 'digest_restored');
  writer.dispose();
});

test('a failed replace reports failure and changes nothing', async () => {
  const { writer, bodies, states } = harness(async () => {
    throw new Error('read-only file system');
  });

  assert.equal(await writer.replace('# Ledger\n', null, 'Could not restore.'), false);
  assert.deepEqual(bodies, [], 'nothing is claimed to have changed');
  assert.equal(states.at(-1)?.kind, 'conflict');
  writer.dispose();
});

test('dispose cancels a pending write', async () => {
  const { writer, writes } = harness(ok('digest_1'));
  writer.edit('# Ledger\nAbandoned');
  writer.dispose();

  await sleep(IDLE_MS * 3);
  assert.equal(writes.length, 0, 'an unmounted surface must not write later');
});

test('navigation waits for text typed after the gate opened', async () => {
  const port = deferredPort();
  const { writer, writes } = harness(port.write);

  writer.edit('# Ledger\nFirst');
  const leaving = writer.requestLeave();
  // The person keeps typing while the gate is waiting on the first write.
  writer.edit('# Ledger\nFirst and second');
  await port.settleAll();

  assert.equal(await leaving, true);
  assert.equal(writer.isDirty(), false, 'nothing typed before leaving was lost');
  assert.equal(writes.at(-1)?.body, '# Ledger\nFirst and second');
  writer.dispose();
});

test('navigation is cancelled when the newest text cannot be written', async () => {
  const port = deferredPort();
  const { writer } = harness(port.write, { flushTimeoutMs: 40 });

  writer.edit('# Ledger\nFirst');
  const leaving = writer.requestLeave();
  writer.edit('# Ledger\nFirst and second');
  // The older write succeeds; the drain's second write never settles.
  port.pending[0]!.resolve('digest_1');

  assert.equal(await leaving, false, 'a satisfied older write is not permission to leave');
  assert.equal(writer.isDirty(), true, 'and the unsaved text is still here');
  writer.dispose();
});
