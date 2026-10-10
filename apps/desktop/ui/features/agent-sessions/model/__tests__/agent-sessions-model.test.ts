import assert from 'node:assert/strict';
import { test } from 'vitest';

import { coverageCopy } from '../coverage.js';
import {
  AGENT_SESSIONS_COPY,
  actionFailureCopy,
  partialNoticeCopy,
  reasonOf,
  resumeStatusCopy,
  resumeUnavailableCopy,
} from '../copy.js';
import { dateGroupLabel, updatedLabel } from '../dates.js';
import { buildHarnessTranscript } from '../../../conversations/transcript/model/harness-transcript/public.js';
import type { HarnessLedgerItem } from '../../../../entities/harness/model/ledger.js';
import type { AgentSessionReason } from '../../../../entities/agent-session/model/contracts.js';

/** The shape imported history takes: a message, with no turn behind it. */
const LEDGER_ITEM: HarnessLedgerItem = {
  id: 'item',
  sequence: 1,
  source: 'user',
  kind: 'user_message',
  turnId: null,
  parentItemId: null,
  textContent: null,
  payloadJson: null,
  contentSha256: null,
  createdAt: 0,
  contentBlocks: [],
  contentBlocksTruncated: false,
};

/** Every reason native code can return. Kept in one place on purpose. */
const EVERY_REASON: AgentSessionReason[] = [
  'source_unavailable',
  'source_permission_denied',
  'source_changed',
  'source_format_changed',
  'source_limited',
  'repository_unavailable',
  'working_copy_unavailable',
  'resume_unsupported',
  'destination_unavailable',
  'catalog_changed',
  'timed_out',
  'internal',
];

test('every reason code has copy, and none of it names a mechanism', () => {
  const forbidden = [
    'process',
    'transport',
    'sidecar',
    'bridge',
    'argv',
    'harness',
    'PTY',
    'parser',
    'SQLite',
    'IPC',
    'JSONL',
    'snapshot',
    'catalog',
  ];
  for (const reason of [...EVERY_REASON, null]) {
    for (const copy of [resumeUnavailableCopy(reason), actionFailureCopy(reason)]) {
      assert.ok(copy.length > 0, `missing copy for ${reason}`);
      assert.doesNotMatch(copy, /agent_session\./, 'a raw reason code must never be shown');
      assert.doesNotMatch(copy, /[/~]\w+\//, 'copy must never contain a path');
      for (const term of forbidden) {
        assert.ok(
          !copy.toLowerCase().includes(term.toLowerCase()),
          `copy for ${reason} names "${term}": ${copy}`,
        );
      }
    }
  }
});

test('a truncated catalog says so rather than hiding the rest of a history', () => {
  assert.equal(partialNoticeCopy('source_limited'), 'Showing the most recent sessions.');
  assert.equal(partialNoticeCopy('source_permission_denied'), AGENT_SESSIONS_COPY.partialFailure);
});

test('coverage keeps the established sessions wording through its feature owner', () => {
  assert.equal(coverageCopy('ready', 'sessions'), 'Activity found.');
  assert.equal(coverageCopy('no_local_history', 'sessions'), 'No activity found.');
  assert.equal(coverageCopy('unsupported_history', 'sessions'), 'History is not available for this agent yet.');
  assert.equal(
    coverageCopy('unsupported_history', 'usage'),
    'Historical usage is not available for this agent yet.',
  );
  assert.equal(coverageCopy('timed_out', 'sessions'), 'Some activity may be missing.');
  assert.equal(coverageCopy('unavailable', 'sessions'), "Couldn't update this agent's activity.");
});

test('an unknown or thrown error becomes a reason code, never a rendered exception', () => {
  assert.equal(reasonOf({ code: 'agent_session.source_changed' }), 'source_changed');
  assert.equal(reasonOf({ code: 'agent_session.not_a_real_reason' }), 'internal');
  assert.equal(reasonOf({ code: 'terminal_agent.not_found' }), 'internal');
  assert.equal(reasonOf(new Error('boom')), 'internal');
  assert.equal(reasonOf(null), 'internal');
  assert.equal(reasonOf('string failure'), 'internal');
});

test('relative time stays compact at every scale a rail has to show', () => {
  const now = Date.UTC(2026, 8, 7, 12, 0, 0);
  const secondsAgo = (seconds: number): number => now / 1000 - seconds;
  assert.equal(updatedLabel(secondsAgo(5), now), 'now');
  assert.equal(updatedLabel(secondsAgo(8 * 60), now), '8m');
  assert.equal(updatedLabel(secondsAgo(3 * 3600), now), '3h');
  assert.equal(updatedLabel(secondsAgo(2 * 86_400), now), '2d');
  assert.equal(updatedLabel(secondsAgo(10 * 86_400), now), '1w');
  // A future timestamp - a clock change, a file written by another machine -
  // reads as "now" rather than as a negative duration.
  assert.equal(updatedLabel(secondsAgo(-600), now), 'now');
});

test('date groups follow the reader, not the calendar', () => {
  const now = Date.UTC(2026, 8, 7, 12, 0, 0);
  const secondsAgo = (seconds: number): number => now / 1000 - seconds;
  assert.equal(dateGroupLabel(secondsAgo(60), now), 'Today');
  assert.equal(dateGroupLabel(secondsAgo(20 * 3600), now), 'Yesterday');
  assert.equal(dateGroupLabel(secondsAgo(3 * 86_400), now), 'Earlier this week');
  assert.equal(dateGroupLabel(secondsAgo(10 * 86_400), now), 'Last week');
  assert.equal(dateGroupLabel(secondsAgo(20 * 86_400), now), 'Earlier this month');
  assert.equal(dateGroupLabel(secondsAgo(400 * 86_400), now), 'Before that');
});

test('imported history renders even though it has no turns', () => {
  // Exec cannot faithfully reconstruct another vendor's turn structure, so
  // imported messages carry no turn id. The transcript builder must show them
  // anyway - if it silently dropped them the pane would be empty again, which
  // is the exact bug this import exists to fix.
  const transcript = buildHarnessTranscript([
    { ...LEDGER_ITEM, id: 'a', sequence: 1, kind: 'user_message', textContent: 'Fix it' },
    { ...LEDGER_ITEM, id: 'b', sequence: 2, kind: 'assistant_message', textContent: 'Fixed' },
  ]);
  assert.equal(transcript.length, 2);
  assert.ok(transcript.every((entry) => entry.kind === 'standalone'));
});

test('a group label is sentence case, never shouted', () => {
  // Every label, and the header that renders them. A rail of uppercase
  // headings reads as a form, not as somebody's week.
  const now = Date.UTC(2026, 8, 7, 12, 0, 0);
  for (const days of [0, 1, 3, 10, 20, 400]) {
    const label = dateGroupLabel(now / 1000 - days * 86_400, now);
    assert.equal(label, label.charAt(0).toUpperCase() + label.slice(1).toLowerCase());
  }
});

test('a row explains an unavailable resume and keeps a safe continuation actionable', () => {
  assert.equal(resumeStatusCopy('working_copy_unavailable'), 'Deleted');
  assert.equal(resumeStatusCopy('repository_unavailable'), 'Not in Exec');
  assert.equal(resumeStatusCopy('destination_unavailable'), 'Agent not ready');
});
