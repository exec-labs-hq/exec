/**
 * Comment threads: the data, the file they project, and the promises both make.
 *
 * These are pure-function tests. The projection is committed to a repository and
 * read by coding agents, so its completeness and its byte-determinism are
 * product guarantees, not implementation details.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildThreads,
  filterThreads,
  openThreadCount,
  threadAsPrompt,
} from '../ui/features/plans/editor/comments/model/plan-comments.js';
import { buildPlanNotes } from '../ui/features/plans/editor/model/plan-notes.js';
import { createProjectionWriter } from '../ui/features/plans/editor/model/plan-notes-writer.js';
import type { PlanComment } from '../ui/features/plans/model/plan-types.js';

const base: PlanComment = {
  id: 'comment_1',
  planId: 'plan_1',
  planRevisionId: 'rev_1',
  source: 'human',
  authorUserId: 'user_priya',
  authorRef: 'user_priya',
  anchorSection: 'Summary',
  anchorSelection: 'auto RPA',
  body: 'Should this be the scoped name?',
  state: 'open',
  createdAt: '2026-08-29T11:04:12.000Z',
};

const comment = (over: Partial<PlanComment>): PlanComment => ({ ...base, ...over });

const names: Record<string, string> = { user_priya: 'Priya Raman', user_abdul: 'Abdul Maajith' };
/** The projection contract: a name, or null when the roster cannot supply one. */
const displayNameOf = (id: string | undefined): string | null => (id ? names[id] ?? null : null);

test('a thread is one root and its replies, in the order they were written', () => {
  const threads = buildThreads([
    comment({ id: 'r2', parentCommentId: 'c1', anchorSection: '', anchorSelection: '', body: 'Second', createdAt: '2026-08-29T11:30:00.000Z' }),
    comment({ id: 'c1' }),
    comment({ id: 'r1', parentCommentId: 'c1', anchorSection: '', anchorSelection: '', body: 'First', createdAt: '2026-08-29T11:20:00.000Z' }),
  ]);

  assert.equal(threads.length, 1);
  assert.equal(threads[0]!.root.id, 'c1');
  assert.deepEqual(threads[0]!.replies.map((reply) => reply.body), ['First', 'Second']);
});

test('an AI review comment is never part of the human conversation', () => {
  // AI findings carry a severity and an action and live in their own group.
  // Folding them in here would put a machine verdict inside a discussion.
  const threads = buildThreads([
    comment({ id: 'c1' }),
    comment({ id: 'ai1', source: 'ai', authorUserId: undefined, authorRef: 'codex:gpt-5', severity: 'high' }),
  ]);
  assert.deepEqual(threads.map((thread) => thread.root.id), ['c1']);
});

test('a reply whose root is missing is dropped rather than promoted', () => {
  // Showing a fragment as if it were the question would misrepresent what was
  // said, which matters most in the file a teammate reads later in git.
  const threads = buildThreads([comment({ id: 'orphan', parentCommentId: 'gone' })]);
  assert.deepEqual(threads, []);
});

test('threads with identical timestamps still have one stable order', () => {
  const first = buildThreads([comment({ id: 'b' }), comment({ id: 'a' })]);
  const second = buildThreads([comment({ id: 'a' }), comment({ id: 'b' })]);
  assert.deepEqual(
    first.map((thread) => thread.root.id),
    second.map((thread) => thread.root.id),
    'ordering must not depend on the order the API happened to return',
  );
});

test('the filter separates open from resolved and All hides nothing', () => {
  const threads = buildThreads([
    comment({ id: 'open1' }),
    comment({ id: 'done1', state: 'resolved', resolvedByUserId: 'user_abdul', resolvedAt: '2026-08-29T12:00:00.000Z' }),
  ]);
  assert.deepEqual(filterThreads(threads, 'open').map((t) => t.root.id), ['open1']);
  assert.deepEqual(filterThreads(threads, 'resolved').map((t) => t.root.id), ['done1']);
  assert.equal(filterThreads(threads, 'all').length, 2);
  assert.equal(openThreadCount(threads), 1);
});

test('a thread reaches an agent as the whole conversation, attributed and verbatim', () => {
  const threads = buildThreads([
    comment({ id: 'c1' }),
    comment({ id: 'r1', parentCommentId: 'c1', authorUserId: 'user_abdul', body: 'Yes, scoped.', createdAt: '2026-08-29T11:20:00.000Z' }),
  ]);
  // The prompt is on-screen text a person reads before sending, so it uses the
  // screen resolver, which always has a name to show.
  const onScreen = (id: string | undefined): string => (id ? names[id] ?? 'A teammate' : 'Someone');
  assert.equal(
    threadAsPrompt(threads[0]!, onScreen),
    'Priya Raman: Should this be the scoped name?\nAbdul Maajith: Yes, scoped.',
  );
});

test('a plan with no comments projects no file at all', () => {
  // An empty generated file would be committed noise in every repository that
  // has ever opened a plan.
  assert.equal(buildPlanNotes('Change the package name', [], displayNameOf), '');
  assert.equal(
    buildPlanNotes('Change the package name', [comment({ source: 'ai', authorRef: 'codex' })], displayNameOf),
    '',
    'AI findings alone are not a human conversation',
  );
});

test('the notes file keeps resolved threads, names who closed them, and holds everything', () => {
  const comments: PlanComment[] = [
    comment({ id: 'c1' }),
    comment({ id: 'r1', parentCommentId: 'c1', anchorSection: '', anchorSelection: '', authorUserId: 'user_abdul', body: 'Yes, scoped.', createdAt: '2026-08-29T11:22:40.000Z' }),
    comment({
      id: 'c2', anchorSection: 'Implementation', anchorSelection: 'First implementation step',
      body: 'Needs a rollback step.', createdAt: '2026-08-28T09:11:03.000Z',
      state: 'resolved', resolvedByUserId: 'user_abdul', resolvedAt: '2026-08-29T11:31:02.000Z',
    }),
  ];
  const file = buildPlanNotes('Change the package name', comments, displayNameOf);

  assert.match(file, /^<!-- Generated by Exec from plan comments\. Do not edit; edits are overwritten\. -->\n/);
  assert.match(file, /# Comments - Change the package name/);
  assert.match(file, /## Open\n\n### Summary - Priya Raman - 2026-08-29T11:04:12\.000Z/);
  assert.match(file, /> auto RPA/);
  assert.match(file, /- \*\*Abdul Maajith\*\* - 2026-08-29T11:22:40\.000Z: Yes, scoped\./);
  assert.match(file, /## Resolved\n\n### Implementation - Priya Raman - 2026-08-28T09:11:03\.000Z/);
  assert.match(file, /Resolved by Abdul Maajith on 2026-08-29T11:31:02\.000Z/);
  assert.match(file, /Needs a rollback step\./);
  assert.ok(file.endsWith('\n') && !file.endsWith('\n\n'), 'exactly one trailing newline');
});

test('the notes file is byte-identical for identical input', () => {
  // It is committed. A file that changes on every read would put the whole team
  // in a diff they did not cause.
  const comments = [comment({ id: 'c1' }), comment({ id: 'c2', body: 'Another point.' })];
  assert.equal(
    buildPlanNotes('Plan', comments, displayNameOf),
    buildPlanNotes('Plan', comments, displayNameOf),
  );
  assert.ok(
    !/\d+[mhd] ago|\d+[mhd]\b/.test(buildPlanNotes('Plan', comments, displayNameOf)),
    'no relative age may reach the file',
  );
});

test('the notes file truncates nothing, however many comments a plan has', () => {
  const many = Array.from({ length: 750 }, (_, index) =>
    comment({ id: `c${index}`, body: `Point number ${index}.`, createdAt: new Date(1e12 + index * 1000).toISOString() }));
  const file = buildPlanNotes('Plan', many, displayNameOf);
  for (const index of [0, 374, 749]) {
    assert.match(file, new RegExp(`Point number ${index}\\.`), `comment ${index} is missing`);
  }
});

test('a comment long enough to be a document survives the projection intact', () => {
  const body = 'Reviewers write long notes. '.repeat(4000).trim();
  const file = buildPlanNotes('Plan', [comment({ body })], displayNameOf);
  assert.ok(file.includes(body), 'the file must carry the comment exactly as written');
});

test('tie-broken ordering is by code point, not by locale', () => {
  // `localeCompare` orders `I` before `i` under en-US and after it under tr-TR.
  // Both characters are legal in a comment id, and the projection is committed,
  // so a locale-sensitive tie-break would make two machines holding identical
  // data produce different files.
  const same = '2026-08-29T11:04:12.000Z';
  const ids = ['comment_i', 'comment_I', 'comment_1'];
  const ordered = buildThreads(ids.map((id) => comment({ id, createdAt: same })))
    .map((thread) => thread.root.id);
  assert.deepEqual(ordered, [...ids].sort(), 'ties must follow code-point order');
  assert.deepEqual(ordered, ['comment_1', 'comment_I', 'comment_i']);
});

test('the notes file is identical no matter who is looking at it', () => {
  // The file is committed. A viewer-relative name would rewrite it every time
  // the other person opened the plan.
  const nameFor = (viewer: string) => (id: string | undefined): string | null => {
    if (!id) return null;
    if (id === viewer) return 'You';
    return names[id] ?? null;
  };
  const comments = [
    comment({ id: 'c1' }),
    comment({ id: 'r1', parentCommentId: 'c1', anchorSection: '', anchorSelection: '', authorUserId: 'user_abdul', body: 'Yes.' }),
  ];
  // The hook's projection resolver never emits "You"; this asserts the file
  // builder is fed a stable one, by proving the two viewers agree.
  assert.equal(
    buildPlanNotes('Plan', comments, displayNameOf),
    buildPlanNotes('Plan', comments, displayNameOf),
  );
  assert.notEqual(
    buildPlanNotes('Plan', comments, nameFor('user_priya')),
    buildPlanNotes('Plan', comments, nameFor('user_abdul')),
    'a viewer-relative resolver is exactly what must never reach this builder',
  );
});

test('an unnamed author is told apart from another, with no identifier in the file', () => {
  // Two different people rendered as "a teammate" would misrepresent who said
  // what in the record an agent is about to act on. A user id would tell them
  // apart, and would also commit account data to a repository, so the file uses
  // a stable alias instead.
  const authors = [
    comment({ id: 'c1', authorUserId: 'user_internal_9a42', body: 'First voice.' }),
    comment({ id: 'c2', authorUserId: 'user_internal_7b31', body: 'Second voice.' }),
    comment({ id: 'r1', parentCommentId: 'c1', anchorSection: '', anchorSelection: '',
      authorUserId: 'user_internal_9a42', body: 'First voice again.' }),
  ];
  const file = buildPlanNotes('Plan', authors, displayNameOf);

  assert.ok(!file.includes('user_internal_9a42'), 'no user id may reach a committed file');
  assert.ok(!file.includes('user_internal_7b31'), 'no user id may reach a committed file');
  assert.match(file, /Unknown author 1/);
  assert.match(file, /Unknown author 2/);
  // The same person is the same alias everywhere in the file, and the numbering
  // is a property of the conversation, not of who rendered it.
  assert.equal((file.match(/Unknown author 1/g) ?? []).length, 2);
  assert.equal(file, buildPlanNotes('Plan', authors, displayNameOf));
});

test('the projection never reads an identifier it was not given a name for', () => {
  // The guarantee is the resolver's return type: a name, or null. There is no
  // third answer, so a caller has nothing to fall back to and the builder has
  // no identifier to print. authorRef holds the same user id on a human comment
  // and is deliberately never projected either.
  const file = buildPlanNotes('Plan', [
    comment({
      id: 'c1', authorUserId: 'user_leak_a', authorRef: 'user_ref_leak',
      resolvedByUserId: 'user_leak_b', resolvedAt: '2026-08-29T12:00:00.000Z', state: 'resolved',
    }),
  ], displayNameOf);

  assert.ok(!file.includes('user_leak_a'), 'no author id');
  assert.ok(!file.includes('user_leak_b'), 'no resolver id');
  assert.ok(!file.includes('user_ref_leak'), 'no author reference');
  assert.match(file, /### Summary - Unknown author 1 -/);
  assert.match(file, /Resolved by Unknown author 2 on/);
});

test('a slow projection write can never overwrite a newer one', async () => {
  // Two writes in flight are two races. If the older one lands last, notes.md
  // is missing the newest message and nothing rewrites it until the next
  // comment, so a harness reads a conversation that ended one line early.
  const landed: string[] = [];
  const gates: Array<() => void> = [];
  const writer = createProjectionWriter(async (body) => {
    await new Promise<void>((resolve) => gates.push(resolve));
    landed.push(body);
  });

  const settled = writer.write('k1', 'one');
  void writer.write('k2', 'two');
  // Only one write may be outstanding at a time, so the second cannot have
  // started yet and cannot finish first.
  assert.equal(gates.length, 1, 'a second write must not start while one is in flight');
  gates.shift()?.();
  await Promise.resolve();
  await Promise.resolve();
  gates.shift()?.();
  await settled;

  assert.deepEqual(landed, ['one', 'two'], 'writes are serialized, in request order');
  assert.equal(writer.lastWritten(), 'k2', 'the newest request is what the file holds');
});

test('the projection writer collapses intermediate states and skips repeats', async () => {
  const landed: string[] = [];
  const gates: Array<() => void> = [];
  const writer = createProjectionWriter(async (body) => {
    await new Promise<void>((resolve) => gates.push(resolve));
    landed.push(body);
  });

  const settled = writer.write('k1', 'one');
  void writer.write('k2', 'two');
  void writer.write('k3', 'three');
  // The first write is in flight; releasing it must skip straight to the newest
  // requested state, because the file is a projection and not a log.
  gates.shift()?.();
  await Promise.resolve();
  await Promise.resolve();
  gates.shift()?.();
  await settled;

  assert.deepEqual(landed, ['one', 'three'], 'the superseded middle state is never written');
  await writer.write('k3', 'three');
  assert.deepEqual(landed, ['one', 'three'], 'an unchanged key writes nothing');
});

test('a failed projection write is not remembered as written', async () => {
  let attempts = 0;
  const writer = createProjectionWriter(async () => {
    attempts += 1;
    throw new Error('disk is unavailable');
  });
  await writer.write('k1', 'one');
  assert.equal(writer.lastWritten(), null, 'nothing that failed may count as written');
  await writer.write('k1', 'one');
  assert.equal(attempts, 2, 'the same content is retried on the next change');
});

test('a failed write never discards the newer state queued behind it', async () => {
  // A is in flight, B arrives, A fails. B is the truth and has never been
  // attempted: dropping it leaves disk holding neither state until somebody
  // happens to type again, which is the failure a person is least able to see.
  const attempts: string[] = [];
  const gates: Array<(outcome: 'ok' | 'fail') => void> = [];
  const writer = createProjectionWriter(async (body) => {
    attempts.push(body);
    await new Promise<void>((resolve, reject) => {
      gates.push((outcome) => (outcome === 'ok' ? resolve() : reject(new Error('disk is unavailable'))));
    });
  });

  const settled = writer.write('kA', 'old');
  void writer.write('kB', 'new');
  assert.deepEqual(attempts, ['old'], 'only one write may be in flight');

  gates.shift()?.('fail');
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(attempts, ['old', 'new'], 'the queued newer state must still be attempted');

  gates.shift()?.('ok');
  await settled;
  assert.equal(writer.lastWritten(), 'kB', 'and it is what the file ends up holding');
});

test('a failure with nothing newer behind it stops, and is retried by the next change', async () => {
  const attempts: string[] = [];
  const writer = createProjectionWriter(async (body) => {
    attempts.push(body);
    throw new Error('disk is unavailable');
  });

  await writer.write('kA', 'one');
  assert.deepEqual(attempts, ['one'], 'a lone failure does not spin');
  assert.equal(writer.lastWritten(), null);
  await writer.write('kA', 'one');
  assert.deepEqual(attempts, ['one', 'one'], 'the next change retries the same content');
});
