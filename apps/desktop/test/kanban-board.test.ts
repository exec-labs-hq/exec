import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  monogramOf,
  planPriorityLabel,
  planProgress,
  planSummaryLine,
  resolvePlanOwner,
} from '../ui/console/cadence/plan-card-data.js';
import { planKey, planKeys } from '../ui/console/cadence/plan-identity.js';
import { planDisplayStatus, planLaneStatus, planStatusMeta } from '../ui/console/cadence/plan-ui.js';
import type { RemoteSubPlan } from '../ui/shared/plan-types.js';

const boardSource = readFileSync(
  new URL('../ui/console/cadence/PlanBoardBody.tsx', import.meta.url),
  'utf8',
);
const glyphSource = readFileSync(
  new URL('../ui/console/cadence/plan-glyphs.tsx', import.meta.url),
  'utf8',
);
const providerSource = readFileSync(
  new URL('../ui/console/cadence/CadenceProvider.tsx', import.meta.url),
  'utf8',
);
const tokenSource = readFileSync(
  new URL('../ui/styles/index.css', import.meta.url),
  'utf8',
);

function subPlan(status: RemoteSubPlan['status'], id: string): RemoteSubPlan {
  return {
    id,
    planId: 'plan_1',
    execTaskId: id,
    title: id,
    position: 0,
    kind: 'implementation',
    status,
    attention: 'none',
    version: 1,
    updatedAt: '2026-08-26T00:00:00Z',
  };
}

// --- plan key ----------------------------------------------------------------

test('a plan key is the EX prefix plus four unambiguous characters', () => {
  const key = planKey('plan_01J8ZK3M9C4XQY');
  assert.match(key, /^EX-[0-9A-HJKMNP-TV-Z]{4}$/);
});

test('a plan key is stable across calls, so it can be quoted and matched', () => {
  const id = 'plan_01J8ZK3M9C4XQY';
  assert.equal(planKey(id), planKey(id));
});

test('different plans get different keys', () => {
  const keys = planKeys(['plan_a', 'plan_b', 'plan_c']);
  assert.equal(new Set(keys.values()).size, 3);
});

test('repeated ids do not become a false collision', () => {
  const keys = planKeys(['plan_a', 'plan_a']);
  assert.deepEqual([...keys.entries()], [['plan_a', planKey('plan_a')]]);
});

test('only a colliding plan-key group widens, preserving unrelated quoted keys', () => {
  const seen = new Map<string, string>();
  let pair: [string, string] | null = null;
  for (let index = 0; index < 100_000 && !pair; index += 1) {
    const id = `collision_candidate_${index}`;
    const key = planKey(id);
    const first = seen.get(key);
    if (first) pair = [first, id];
    else seen.set(key, id);
  }
  assert.ok(pair, 'expected a deterministic four-character collision');

  const unrelated = 'unrelated_plan_key';
  const keys = planKeys([...pair, unrelated]);
  assert.equal(keys.get(unrelated), planKey(unrelated));
  assert.equal(keys.get(pair[0])?.length, 8, 'only the colliding pair extends to five characters');
  assert.equal(keys.get(pair[1])?.length, 8, 'only the colliding pair extends to five characters');
});

test('a key never contains an ambiguous I, L, O, or U', () => {
  for (let index = 0; index < 500; index += 1) {
    const key = planKey(`plan_${index}`).slice(3);
    assert.ok(!/[ILOU]/.test(key), `ambiguous glyph in ${key}`);
  }
});

// --- summary line ------------------------------------------------------------

test('the summary is the first real paragraph, not the title or a heading', () => {
  const body = [
    '# Investigate duplicate task claims',
    '',
    '## Summary',
    '',
    'When the daemon restarts mid-claim, two workers can both believe they own the task.',
    '',
    '## Implementation',
    '',
    '- [ ] Add a lease <!-- exec:task=t1 -->',
  ].join('\n');
  assert.equal(
    planSummaryLine(body),
    'When the daemon restarts mid-claim, two workers can both believe they own the task.',
  );
});

test('the summary collapses to a single line and strips markdown', () => {
  const body = '# T\n\nUse `execd` for **audio** and see [the doc](https://x.test).\nSecond line.';
  assert.equal(planSummaryLine(body), 'Use execd for audio and see the doc. Second line.');
});

test('the summary skips code fences and checklist items', () => {
  const body = '# T\n\n```\ncode here\n```\n\n- [x] done <!-- exec:task=t1 -->\n\nReal description.';
  assert.equal(planSummaryLine(body), 'Real description.');
});

test('a plan with no confirmed body has no description, never a branch id', () => {
  // A generated worktree branch is not a sentence. Printing `wt-nd6qh` in the
  // description slot tells the reader something false about the plan.
  assert.equal(planSummaryLine(null), '');
  assert.equal(planSummaryLine('   '), '');
  assert.equal(planSummaryLine('# Only a title'), '');
});

test('priority labels are explicit and have a neutral default', () => {
  assert.equal(planPriorityLabel('none'), 'No priority');
  assert.equal(planPriorityLabel('urgent'), 'Urgent');
  assert.equal(planPriorityLabel('high'), 'High');
  assert.equal(planPriorityLabel('medium'), 'Medium');
  assert.equal(planPriorityLabel('low'), 'Low');
});

test('a missing description removes the summary row so the card is actually shorter', () => {
  assert.ok(boardSource.includes('{summary && ('), 'the summary row must be conditional');
  assert.ok(!boardSource.includes('min-h-[calc(var(--type-caption-size)*var(--type-caption-line-height))]'));
  assert.ok(!boardSource.includes('w-3/4 rounded-pill bg-muted'), 'hydration must not paint a fake description');
  assert.ok(!/planSummaryLine\(detail\?\.body, plan\.branch\)/.test(boardSource));
});

test('an unresolved owner renders no invented identity', () => {
  assert.ok(!boardSource.includes('ProfileGlyph'));
  assert.ok(!boardSource.includes('"Member"'));
  assert.ok(boardSource.includes('{owner.name && ('));
});

test('a member with neither a display name nor an avatar resolves as unknown', () => {
  const owner = resolvePlanOwner({
    ownerUserId: 'user_incomplete',
    member: { user_id: 'user_incomplete', display_name: '  ', avatar_url: '  ' },
  });
  assert.equal(owner.kind, 'unknown');
  assert.equal(owner.name, '');
  assert.equal(owner.monogram, '');
});

test('an avatar without a display name is not enough to invent creator attribution', () => {
  const owner = resolvePlanOwner({
    ownerUserId: 'user_incomplete',
    member: { user_id: 'user_incomplete', display_name: '  ', avatar_url: 'https://example.test/avatar.png' },
  });
  assert.equal(owner.kind, 'unknown');
  assert.equal(owner.name, '');
});

test('the signed-in user fills an incomplete member mirror for their own card', () => {
  const owner = resolvePlanOwner({
    ownerUserId: 'user_current',
    member: { user_id: 'user_current', display_name: '  ', avatar_url: '  ' },
    currentUser: {
      userId: 'user_current',
      displayName: 'A Maajith',
      avatarUrl: 'https://example.test/current-user.png',
    },
  });
  assert.equal(owner.kind, 'person');
  assert.equal(owner.name, 'A Maajith');
  assert.equal(owner.avatarUrl, 'https://example.test/current-user.png');
});

test('priority and plan id form one compact left cluster opposite the repository', () => {
  const card = boardSource.slice(boardSource.indexOf('function PlanCard'), boardSource.indexOf('function Lane'));
  assert.ok(card.includes('flex items-center justify-between gap-2'));
  assert.ok(card.includes('flex shrink-0 items-center gap-1.5'));
  assert.ok(card.indexOf('<PriorityPicker plan={plan} />') < card.indexOf('{planKey}'));
  assert.ok(card.indexOf('{planKey}') < card.indexOf('plan.repositoryName'));
  assert.ok(!card.includes('grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]'));
  assert.ok(card.includes('ml-auto min-w-0 text-right'), 'repository must stay at the right edge');
  assert.ok(/text-\[13px\] font-semibold/.test(card), 'the title stays the dominant line');
  assert.ok(tokenSource.includes('--type-micro-size: 10px'), 'the micro size must be a token');
  assert.ok(tokenSource.includes('@utility type-micro'), 'and exposed as a named type role');
});

test('the micro identifier uses the opaque contrast-safe token, not compounded muted alpha', () => {
  const card = boardSource.slice(boardSource.indexOf('function PlanCard'), boardSource.indexOf('function Lane'));
  assert.ok(card.includes('text-kanban-micro-foreground'));
  assert.ok(!card.includes('text-muted-foreground/80'));
  const dark = tokenSource.slice(0, tokenSource.indexOf("[data-theme='light']"));
  const light = tokenSource.slice(tokenSource.indexOf("[data-theme='light']"));
  assert.ok(
    dark.includes('--kanban-micro-foreground: color-mix(in srgb, var(--foreground) 52%, var(--card))'),
  );
  assert.ok(
    light.includes('--kanban-micro-foreground: color-mix(in srgb, var(--foreground) 60%, var(--card))'),
  );
});

test('the board and progress ring expose their promised keyboard interactions', () => {
  const card = boardSource.slice(boardSource.indexOf('function PlanCard'), boardSource.indexOf('function Lane'));
  assert.ok(boardSource.includes('tabIndex={0}'));
  assert.ok(boardSource.includes('onKeyDown={onBoardKeyDown}'));
  assert.ok(boardSource.includes('board.scrollBy({ left: step })'));
  assert.ok(card.includes('<button'), 'the card action must be native, not a button role');
  assert.ok(!card.includes('role="button"'), 'the focusable progress ring cannot be nested in a button role');
  assert.ok(card.includes('pointer-events-auto'), 'the ring must remain independently reachable');
  assert.ok(glyphSource.includes('<Tooltip content={progress.label} hasHoverIndication={false}>'));
  assert.ok(glyphSource.includes('role="img"'));
  assert.ok(glyphSource.includes('tabIndex={0}'));
  assert.ok(glyphSource.includes('event.stopPropagation()'));
});

test('priority is a separate persisted interaction, with distinct glyphs and no card-open event leak', () => {
  const card = boardSource.slice(boardSource.indexOf('function PlanCard'), boardSource.indexOf('function Lane'));
  assert.ok(boardSource.includes('function PriorityPicker'));
  assert.ok(boardSource.includes('user?.id === plan.ownerUserId'));
  assert.ok(boardSource.includes('await setPlanPriority(plan.id, priority, plan.version)'));
  assert.ok(card.includes('<PriorityPicker plan={plan} readOnly={unavailable} />'));
  assert.ok(card.includes('pointer-events-auto'));
  assert.ok(glyphSource.includes('PriorityUrgentGlyph'));
  assert.ok(glyphSource.includes('PriorityHighGlyph'));
  assert.ok(glyphSource.includes('PriorityMediumGlyph'));
  assert.ok(glyphSource.includes('PriorityLowGlyph'));
  assert.ok(boardSource.includes('width={164}'));
  assert.ok(boardSource.includes('alignment="start"'));
  assert.ok(boardSource.includes('className={`type-micro flex h-7 w-full'));
  assert.ok(boardSource.includes('PRIORITY_OPTION_TONE[priority]'));
  assert.ok(boardSource.includes('className="flex flex-col gap-1 p-1"'));
  assert.ok(boardSource.includes('inline-flex h-5 items-center gap-1.5 rounded-compact-control px-1.5'));
  assert.ok(boardSource.includes('items-center rounded-compact-control px-1.5 text-left'));
  assert.ok(boardSource.includes('justify-center rounded-compact-control outline-none'));
  assert.ok(boardSource.includes('className="border border-border p-1 shadow-floating"'));
  assert.ok(tokenSource.includes('--radius-compact-control-base: 5px'));
  assert.ok(tokenSource.includes('--radius-compact-control: var(--radius-compact-control-base)'));
  assert.ok(boardSource.includes('bg-danger/10 text-danger'));
  assert.ok(boardSource.includes('bg-act/10 text-act'));
  assert.ok(boardSource.includes('bg-agent/10 text-agent'));
  assert.ok(!boardSource.includes('opacity-0 group-hover:opacity-100 focus-visible:opacity-100'));
  assert.ok(!boardSource.includes('currentPriority !== "none" && <span className="font-medium">{label}</span>'));
  assert.ok(boardSource.includes('<PlanPriorityGlyph priority={currentPriority} size="sm" />'));
  assert.ok(boardSource.includes('Icon icon={CheckGlyph}'));
  assert.ok(!boardSource.includes('>✓</span>'));
  assert.ok(boardSource.includes('selected ? "bg-accent"'));
});

test('creator attribution is real and the visual update age stays quiet', () => {
  const card = boardSource.slice(boardSource.indexOf('function PlanCard'), boardSource.indexOf('function Lane'));
  assert.ok(boardSource.includes('{owner.name && ('));
  assert.ok(boardSource.includes('<OwnerAvatar owner={owner} />'));
  assert.ok(boardSource.includes('currentUser: user ? {'));
  assert.ok(boardSource.includes('displayName: user.fullName?.trim() || user.username?.trim() || ""'));
  assert.ok(boardSource.includes('className="sr-only">Updated </span>'));
  assert.ok(boardSource.includes('title={`Updated ${relativeAge}`}'));
  assert.ok(boardSource.includes('{relativeAge}'));
  assert.ok(card.includes('className="type-micro mt-2.5 flex items-center gap-2 text-muted-foreground"'));
  assert.ok(!card.includes('text-[var(--type-hint-size)]'));
  assert.ok(!boardSource.includes('Updated {relativeAge}'));
  assert.ok(!boardSource.includes('font-medium leading-(--type-caption-line-height) tabular-nums text-foreground'));
});

test('the card trims only its top inset while preserving side and footer breathing room', () => {
  const card = boardSource.slice(boardSource.indexOf('function PlanCard'), boardSource.indexOf('function Lane'));
  assert.ok(card.includes('px-3 pb-3 pt-2.5'));
  assert.ok(card.includes('"bg-card hover:bg-accent/40"'));
  assert.ok(!card.includes('bg-card p-3'));
});

test('plan errors use approved safe copy and the shared Banner component', () => {
  assert.ok(boardSource.includes('from "@astryxdesign/core/Banner"'));
  assert.ok(boardSource.includes('title="Couldn\'t load plans."'));
  assert.ok(boardSource.includes('title="Couldn\'t refresh plans."'));
  assert.ok(!boardSource.includes('plansError?.message'));
});

test('a very long description is capped before it reaches the DOM', () => {
  const summary = planSummaryLine(`# T\n\n${'word '.repeat(400)}`);
  assert.ok(summary.length <= 204, `expected a capped summary, got ${summary.length}`);
  assert.ok(summary.endsWith('...'));
});

// --- progress ring -----------------------------------------------------------

test('a plan with no checklist has no ring at all', () => {
  assert.equal(planProgress([]), null);
});

test('progress reports the exact count for the tooltip and the aria-label', () => {
  const progress = planProgress([
    subPlan('done', 'a'),
    subPlan('done', 'b'),
    subPlan('done', 'c'),
    subPlan('todo', 'd'),
    subPlan('todo', 'e'),
    subPlan('in_progress', 'f'),
    subPlan('todo', 'g'),
  ]);
  assert.equal(progress?.label, '3 of 7 checks done');
  assert.equal(progress?.done, 3);
  assert.equal(progress?.total, 7);
});

test('one check reads in the singular', () => {
  assert.equal(planProgress([subPlan('todo', 'a')])?.label, '0 of 1 check done');
});

test('a blocked check dominates the tone, so a nearly-done plan cannot look calm', () => {
  const progress = planProgress([
    subPlan('done', 'a'),
    subPlan('done', 'b'),
    subPlan('blocked', 'c'),
  ]);
  assert.equal(progress?.tone, 'danger');
  assert.equal(progress?.label, '2 of 3 checks done, 1 blocked');
});

test('a fully finished checklist is success, a partial one is act', () => {
  assert.equal(planProgress([subPlan('done', 'a')])?.tone, 'success');
  assert.equal(planProgress([subPlan('done', 'a'), subPlan('todo', 'b')])?.tone, 'act');
  assert.equal(planProgress([subPlan('todo', 'a')])?.tone, 'muted');
});

// --- owner -------------------------------------------------------------------

test('an agent-owned plan is attributed to the harness, not the human record', () => {
  const owner = resolvePlanOwner({
    ownerUserId: 'user_1',
    harness: { id: 'codex', name: 'Codex' },
    member: { user_id: 'user_1', display_name: 'Neville', avatar_url: 'https://x.test/a.png' },
  });
  assert.equal(owner.kind, 'harness');
  assert.equal(owner.name, 'Codex');
  assert.equal(owner.harnessId, 'codex');
});

test('a human-owned plan uses the member display name and avatar', () => {
  const owner = resolvePlanOwner({
    ownerUserId: 'user_1',
    member: { user_id: 'user_1', display_name: 'Neville Ray', avatar_url: 'https://x.test/a.png' },
  });
  assert.equal(owner.kind, 'person');
  assert.equal(owner.name, 'Neville Ray');
  assert.equal(owner.avatarUrl, 'https://x.test/a.png');
  assert.equal(owner.monogram, 'NR');
});

test('a member with no avatar still gets a monogram circle', () => {
  const owner = resolvePlanOwner({
    ownerUserId: 'user_1',
    member: { user_id: 'user_1', display_name: 'Ami', avatar_url: '' },
  });
  assert.equal(owner.avatarUrl, undefined);
  assert.equal(owner.monogram, 'A');
});

test('an unresolved owner is neutral and nameless rather than a guess', () => {
  const owner = resolvePlanOwner({ ownerUserId: 'user_gone' });
  assert.equal(owner.kind, 'unknown');
  assert.equal(owner.name, '');
});

test('a monogram uses the first and last word, never the middle', () => {
  assert.equal(monogramOf('Ada Byron Lovelace'), 'AL');
  assert.equal(monogramOf(''), '');
});

// --- board structure ---------------------------------------------------------

test('Draft is the first lane and every execution state follows it', () => {
  const order = [...boardSource.matchAll(/\{\s*id:\s*"([a-z_]+)"/g)].map((match) => match[1]);
  assert.deepEqual(order, ['draft', 'blocked', 'in_progress', 'review', 'done']);
});

test('legacy pre-work statuses remain visible as in progress', () => {
  assert.equal(planDisplayStatus('backlog'), 'in_progress');
  assert.equal(planDisplayStatus('planning'), 'in_progress');
  const confirmed = { confirmedPlanRevisionId: 'revision-1' };
  assert.equal(planStatusMeta({ status: 'backlog', ...confirmed }).label, 'In progress');
  assert.equal(planStatusMeta({ status: 'planning', ...confirmed }).label, 'In progress');
});

test('a plan with no confirmed revision reads as a draft everywhere', () => {
  // The board filed these under Draft while the list called them In progress.
  // One derivation now answers for both surfaces.
  assert.equal(planLaneStatus({ status: 'in_progress' }), 'draft');
  assert.equal(planStatusMeta({ status: 'in_progress' }).label, 'Draft');
  assert.equal(
    planLaneStatus({ status: 'in_progress', confirmedPlanRevisionId: 'revision-1' }),
    'in_progress',
  );
});

test('every lane uses the same transparent surface', () => {
  assert.ok(!boardSource.includes('tint?:'));
  assert.ok(!boardSource.includes('background: meta.tint'));
  assert.ok(!tokenSource.includes('--kanban-lane-act'));
  assert.ok(!tokenSource.includes('--kanban-lane-review'));
});

test('no lane is a bordered or filled container: only cards carry a surface', () => {
  const lane = boardSource.slice(boardSource.indexOf('function Lane'), boardSource.indexOf('export function PlanBoardBody'));
  assert.ok(!/className="[^"]*\bbg-card\b/.test(lane), 'a lane must not use the card surface');
  assert.ok(!/className="[^"]*\bborder\b/.test(lane), 'a lane must not draw a border');
});

test('the board keeps no drag, move, or per-lane create affordance', () => {
  assert.ok(!/draggable|onDrop|onDragStart/.test(boardSource));
  assert.ok(!/aria-label="Add plan"|icon="plus"/.test(boardSource));
});

test('an empty lane is one sentence and carries no icon art', () => {
  for (const copy of [
    'Nothing blocked.',
    'Nothing in progress.',
    'Nothing in review.',
    'Nothing finished yet.',
  ]) {
    assert.ok(boardSource.includes(copy), `missing empty copy: ${copy}`);
  }
  assert.ok(!boardSource.includes('EmptyState'), 'lanes must not render EmptyState art');
});

test('the repository is suppressed when a single repository is selected', () => {
  assert.ok(boardSource.includes('showRepository={repositoryId === "all"}'));
});

test('the repository shares the metadata row and owns its right edge', () => {
  const card = boardSource.slice(boardSource.indexOf('function PlanCard'), boardSource.indexOf('function Lane'));
  const idRow = card.slice(card.indexOf('{planKey}') - 800, card.indexOf('{planKey}') + 900);
  assert.ok(idRow.includes('plan.repositoryName'), 'repository must sit on the identifier line');
  assert.ok(idRow.includes('ml-auto min-w-0 text-right'));
  assert.ok(card.includes('Archived'), 'an unavailable repository must be distinguished from the repository label');
});

test('a card does not repeat the status glyph of the lane it already sits in', () => {
  const card = boardSource.slice(boardSource.indexOf('function PlanCard'), boardSource.indexOf('function Lane'));
  assert.ok(!card.includes('<PlanStatusGlyph'), 'the status glyph belongs to the lane header only');
});

test('a lane has one left edge: header, cards, and empty line share the inset', () => {
  const lane = boardSource.slice(boardSource.indexOf('function Lane'), boardSource.indexOf('export function PlanBoardBody'));
  assert.ok(/<header className="flex h-9 shrink-0 items-center gap-1.5 px-2"/.test(lane));
  assert.ok(/overflow-y-auto px-2 pb-3/.test(lane));
  assert.ok(!/<p className="px-1 /.test(lane), 'the empty line must not add its own inset');
});

test('the card footer pins the ring and quiet age and truncates only a real name', () => {
  assert.ok(boardSource.includes('min-w-0 flex-1'), 'the name group must be the shrinking one');
  assert.ok(boardSource.includes('shrink-0 tabular-nums'), 'the compact update age must not shrink');
  assert.ok(boardSource.includes('className="sr-only">Updated </span>'));
  assert.ok(!boardSource.includes('owner.name || "Member"'));
});

test('the summary exists only when real content resolves', () => {
  // The pixel literal, not `text-[var(--type-caption-size)]`: Tailwind reads a
  // bare var() after `text-` as a colour, so the token form emitted an invalid
  // `color` and left the line at the inherited 16px.
  assert.ok(/truncate text-\[12\.5px\]/.test(boardSource));
  assert.ok(boardSource.includes('{summary && ('));
  assert.ok(!boardSource.includes('min-h-[calc(var(--type-caption-size)*var(--type-caption-line-height))]'));
});

test('the progress ring shows no digit and exposes the exact count through Tooltip', () => {
  assert.ok(glyphSource.includes('<Tooltip content={progress.label} hasHoverIndication={false}>'));
  assert.ok(glyphSource.includes('aria-label={progress.label}'));
  assert.ok(!/<text/.test(glyphSource), 'no digit may be drawn inside a 12px ring');
});

test('the card aria-label carries the count, so it is not hover-only', () => {
  assert.ok(boardSource.includes('progress?.label'));
});

// --- hydration contract ------------------------------------------------------

test('detail hydration is bounded and viewport-driven, not N+1 across the org', () => {
  assert.ok(providerSource.includes('const DETAIL_CONCURRENCY = 4'));
  assert.ok(boardSource.includes('IntersectionObserver'));
});

test('cached detail is keyed by plan version, so a stale summary self-invalidates', () => {
  assert.ok(providerSource.includes('cached.version >= plan.version'));
});

test('switching organizations cannot expose another workspace detail or list cache', () => {
  assert.ok(providerSource.includes('epoch: detailScope.current.epoch + 1'));
  assert.ok(providerSource.includes('next.epoch !== scope.epoch || next.organizationId !== scope.organizationId'));
  assert.ok(providerSource.includes('next.epoch !== currentScope.epoch'));
  assert.ok(!providerSource.includes('inFlight.current.clear();'));
  assert.ok(providerSource.includes('const [plansScope, setPlansScope] = useState<string | null>(null)'));
  assert.ok(providerSource.includes('const visiblePlans = plansAreCurrent ? plans : []'));
  assert.ok(providerSource.includes('const visiblePlansError = plansErrorIsCurrent ? plansError : null'));
});

test('owner attribution follows every bounded member page, not only the first 25 members', () => {
  assert.ok(providerSource.includes('const MEMBER_PAGE_SIZE = 100'));
  assert.ok(providerSource.includes('for (let pageIndex = 0; pageIndex < MAX_MEMBER_PAGES; pageIndex += 1)'));
  assert.ok(providerSource.includes('organizationMembersList(organizationId, cursor, MEMBER_PAGE_SIZE)'));
  assert.ok(providerSource.includes('if (!page.next_cursor) break;'));
});

test('the board reaches priority only through the finite provider boundary', () => {
  assert.ok(providerSource.includes('planSetPriority('));
  assert.ok(!boardSource.includes('invokeFinite('));
});
