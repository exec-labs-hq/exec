/**
 * Agent sessions: copy, grouping, state contracts, and the boundaries that must
 * not be crossed.
 *
 * Feature: `planning/features/2026-09-07-filesystem-backed-agent-sessions.md`.
 *
 * The behavioural assertions run real module code. The structural assertions
 * read source, because some of this feature's guarantees are about what the
 * renderer is never allowed to hold - a path, a program, an argument - and the
 * only way to prove an absence is to look.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  AGENT_SESSIONS_COPY,
  actionFailureCopy,
  dateGroupLabel,
  partialNoticeCopy,
  reasonOf,
  resumeStatusCopy,
  resumeUnavailableCopy,
  updatedLabel,
} from '../ui/console/agent-sessions/agent-session-copy.js';
import { buildHarnessTranscript } from '../ui/console/harness-transcript.js';
import type { AgentSessionReason, HarnessLedgerItem } from '../ui/shared/ipc.js';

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

const read = (path: string): string =>
  readFileSync(new URL(`../ui/${path}`, import.meta.url), 'utf8');

const paneSource = read('console/agent-sessions/AgentSessionsPane.tsx');
const hookSource = read('console/agent-sessions/useAgentSessions.ts');
const continueSource = read('console/agent-sessions/ContinueAgentSession.tsx');

/**
 * Source with comments removed.
 *
 * Structural assertions here are about what the code does. The comments are
 * allowed - required, even - to name the things the code must never touch.
 */
const withoutComments = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const ipcSource = read('shared/ipc.ts');
const mainSource = read('console/main.tsx');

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
  // The count is stated in the list too, so "showing the most recent" is
  // never the only evidence that rows are missing.
  assert.match(paneSource, /Showing \{view\.rows\.length\} of \{view\.total\}/);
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

test('an untitled session is named by its own identity, never by its kind', () => {
  // A rail of rows all reading "Codex session" identifies nothing. Native code
  // owns the name; this asserts the surface never invents a placeholder.
  const surface = withoutComments(`${paneSource}\n${hookSource}`);
  assert.doesNotMatch(surface, /session['"`]\s*\}|Untitled|Unnamed/);
  assert.match(paneSource, /\{session\.title\}/);
});

test('a group label is sentence case, never shouted', () => {
  // Every label, and the header that renders them. A rail of uppercase
  // headings reads as a form, not as somebody's week.
  const now = Date.UTC(2026, 8, 7, 12, 0, 0);
  for (const days of [0, 1, 3, 10, 20, 400]) {
    const label = dateGroupLabel(now / 1000 - days * 86_400, now);
    assert.equal(label, label.charAt(0).toUpperCase() + label.slice(1).toLowerCase());
  }
  assert.doesNotMatch(paneSource, /uppercase/);
});

test('a closed group summarises the agents inside it', () => {
  // A count says how much; the marks say what kind. Both, or a closed group is
  // a lid rather than a summary.
  assert.match(paneSource, /\{collapsed && <GroupAgents rows=\{group\.rows\} \/>\}/);
  assert.match(paneSource, /MAX_GROUP_AGENT_MARKS/);
  // Silent to assistive technology: the count is the fact.
  const marks = paneSource.slice(paneSource.indexOf('function GroupAgents'));
  assert.match(marks, /aria-hidden="true"/);
});

test('the renderer never holds a path, a program, or an argument for a session', () => {
  const surface = withoutComments(`${paneSource}\n${hookSource}\n${continueSource}`);
  for (const forbidden of [/sourcePath/, /nativeSessionId/, /recordedCwd/, /argv/, /program/, /\.codex/, /\.claude/]) {
    assert.doesNotMatch(surface, forbidden, `the surface must not reference ${forbidden}`);
  }
  // The IPC types are the contract that makes that true rather than incidental.
  // Comments are stripped first: they are allowed to say "never a path", and
  // the assertion is about the fields, not the prose around them.
  const contract = ipcSource
    .slice(
      ipcSource.indexOf('export interface AgentSessionSummary'),
      ipcSource.indexOf('export const agentSessionCatalogPage'),
    )
    .replace(/\/\*\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(contract, /path|program|args|cwd|env/i);
});

test('a Terminal resume carries a ticket and nothing else', () => {
  // Not even an agent id: native code already resolved the program, so there is
  // no decision left for the renderer to get wrong or for a bug to redirect.
  assert.match(
    ipcSource,
    /pty_create_agent_session', \{ id, ticket_id: ticketId, cols, rows \}/,
  );
  const call = ipcSource.slice(
    ipcSource.indexOf('export const ptyCreateAgentSession'),
    ipcSource.indexOf('export const ptyWrite'),
  );
  assert.doesNotMatch(call, /thread_id|agent_id|cwd/);
});

test('a refresh keeps rows a person can still read', () => {
  // The failure branch only replaces the list when there is nothing in it.
  assert.match(
    hookSource,
    /if \(rowCountRef\.current > 0\) \{[\s\S]{0,240}setStale\(true\)/,
  );
  assert.match(hookSource, /\} else \{\s*setFailure\(reason\);/);
});

test('a result from a repository the person has left is discarded, not merged', () => {
  assert.match(hookSource, /const generation = generationRef\.current;/);
  const guards = hookSource.match(/if \(generation !== generationRef\.current\) return;/g) ?? [];
  assert.ok(guards.length >= 4, 'every await must be followed by a generation check');
  assert.match(hookSource, /generationRef\.current \+= 1;/);
});

test('a replaced snapshot stops paging instead of restarting the list', () => {
  assert.match(
    hookSource,
    /if \(page\.status === 'changed'\) \{[\s\S]{0,200}setCursor\(null\);[\s\S]{0,40}return;/,
  );
});

test('reopening a session is one activation, and the second action is reachable by keyboard', () => {
  // The row itself is the button. A date group discloses; a session never
  // does, because expanding is not what anybody came here to do. A safe
  // continuation becomes the direct action only when Resume is unavailable.
  assert.match(paneSource, /onClick=\{resumable \? onActivate : continuable \? onContinue : undefined\}/);
  const row = paneSource.slice(paneSource.indexOf('function SessionRow'));
  assert.doesNotMatch(row, /aria-expanded/);
  // The overflow button is revealed by focus as well as hover, so it is not a
  // pointer-only affordance.
  assert.match(paneSource, /group-focus-within\/row:opacity-100/);
  assert.match(paneSource, /aria-label=\{`More actions for \$\{session\.title\}`\}/);
});

test('a continuation confirmation is single-flight before React can repaint', () => {
  // `disabled` arrives after React commits state. The ref is the synchronous
  // guard for a second pointer event in that short interval.
  assert.match(continueSource, /const submittingRef = useRef\(false\);/);
  assert.match(continueSource, /if \(submittingRef\.current \|\| chosen === null\) return;/);
  assert.match(continueSource, /disabled=\{submitting\}/);
  assert.match(paneSource, /const continuationInFlight = useRef\(false\);/);
  assert.match(paneSource, /if \(continuationInFlight\.current\) return;/);
});

test('every date group collapses, and only the recent ones start open', () => {
  // A repository accumulates sessions forever. Without this the rail is a
  // scroll with no shape.
  assert.match(paneSource, /aria-expanded=\{!collapsed\}/);
  assert.match(paneSource, /aria-controls=\{listId\}/);
  assert.match(paneSource, /collapseOverrides\[group\.label\] \?\? !group\.recent/);
  assert.match(paneSource, /RECENT_GROUPS: ReadonlySet<string> = new Set\(\[COPY\.today\]\)/);
  // A closed group still says how much is behind it.
  assert.match(paneSource, /\{group\.rows\.length\}/);
});

test('paging cannot stall behind collapsed groups', () => {
  // A list shorter than its scroller never fires a scroll event, so the scroll
  // trigger alone would strand the rest of the history.
  assert.match(paneSource, /scroller\.scrollHeight <= scroller\.clientHeight\) view\.loadMore\(\)/);
});

test('a row explains an unavailable resume and keeps a safe continuation actionable', () => {
  assert.equal(resumeStatusCopy('working_copy_unavailable'), 'Deleted');
  assert.equal(resumeStatusCopy('repository_unavailable'), 'Not in Exec');
  assert.equal(resumeStatusCopy('destination_unavailable'), 'Agent not ready');
  assert.match(paneSource, /onClick=\{resumable \? onActivate : continuable \? onContinue : undefined\}/);
  assert.match(paneSource, /disabled=\{!actionable \|\| busy\}/);
  assert.match(paneSource, /<Chip>\{resumeStatusCopy\(session\.resumeReason\)\}<\/Chip>/);
  // The compact row says why; the spoken label carries the full explanation.
  assert.match(paneSource, /resumeUnavailableCopy\(session\.resumeReason\)/);
});

test('a row is one line, and the time and the menu share one slot', () => {
  // A second line repeated the same label on nearly every row and doubled the
  // height of the rail to say it.
  const row = paneSource.slice(paneSource.indexOf('function SessionRow'));
  assert.match(row, /flex h-7 w-full items-center/);
  assert.match(row, /group-hover\/row:opacity-0/);
});

test('the working copy is named only when reopening would touch another checkout', () => {
  assert.match(paneSource, /\{session\.workingCopyLabel && \(/);
  assert.match(paneSource, /<Chip>\{session\.workingCopyLabel\}<\/Chip>/);
});

test('continuing names its destination and states what is shared', () => {
  assert.match(continueSource, /Continue with \{chosen\.name\}\?/);
  // The disclosure includes the uncomfortable half, or it is not one.
  assert.match(continueSource, /read-only history/);
  assert.match(continueSource, /will be given the location of that session/);
  assert.match(continueSource, /This repository stays the source of truth/);
  // Only agents that can actually start are offered.
  assert.match(continueSource, /useReadyHarnesses\(\)/);
  // Escape steps back one decision at a time.
  assert.match(continueSource, /if \(chosen\) setChosen\(null\);\s*else onCancel\(\);/);
});

test('a continuation excerpt never enters the renderer at all', () => {
  // The renderer carries a single-use ticket. Native code holds the text and
  // redeems the ticket inside the ordinary send path.
  const contract = ipcSource.slice(
    ipcSource.indexOf('export type AgentSessionContinueOutcome'),
    ipcSource.indexOf('/** One page of the current snapshot'),
  );
  assert.doesNotMatch(contract, /prompt|excerpt|transcript/i);
  assert.match(contract, /ticketId: string/);
  // Both destinations redeem a ticket. Neither is handed the text.
  assert.match(
    mainSource,
    /sendHarnessText\(ready\.binding\.sessionId, '', \[\], outcome\.displayText, outcome\.ticketId\)/,
  );
  assert.match(mainSource, /sendTerminalContinuation\(/);
  assert.doesNotMatch(mainSource, /outcome\.prompt/);
});

test('continuation offers both experiences, and routes each to its own delivery', () => {
  assert.match(continueSource, /id: `chat:\$\{harness\.harnessId\}`/);
  assert.match(continueSource, /id: `terminal:\$\{agent\.id\.replace/);
  assert.match(continueSource, /label="Chat agents"/);
  assert.match(continueSource, /label="Terminal agents"/);
});

test('a terminal handover is typed by native code, not by this layer', () => {
  // The handover names where the earlier session lives. The renderer owns the
  // timing and nothing else.
  const pane = read('console/editor/TerminalPane.tsx');
  assert.match(pane, /ptyWriteAgentPrompt\(wireId, ticketId\)/);
  assert.match(pane, /await ptyWrite\(wireId, TERMINAL_SUBMIT_KEY\)/);
  // Both delivery paths share one ordering, so the wire checks cannot drift.
  assert.equal(pane.match(/async function deliverTerminalPrompt/g)?.length, 1);
});

test('a Terminal session reopens in the worktree it ran in', () => {
  const region = mainSource.slice(
    mainSource.indexOf('const resumeAgentSession'),
    mainSource.indexOf('const continueAgentSession'),
  );
  assert.match(region, /threadId: outcome\.threadId/);
  assert.doesNotMatch(region, /threadId: activeThread/);
  // A session already open is focused rather than started a second time.
  assert.match(region, /tab\.launch\.ticketId === outcome\.ticketId/);
  assert.match(region, /activateTab\(current, existing\.id\)/);
});

test('resuming a session reuses the durable session resume path', () => {
  const region = mainSource.slice(
    mainSource.indexOf('const resumeAgentSession'),
    mainSource.indexOf('const continueAgentSession'),
  );
  assert.match(region, /await agentSessionResume\(/);
  assert.doesNotMatch(region, /resumeHarnessSession\(/, 'native resume stays owned by that path');
});
