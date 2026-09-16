import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  formatHarnessName,
  monogramOf,
  planPriorityLabel,
  planProgress,
  planSummaryLine,
  resolvePlanOwner,
} from '../ui/features/plans/board/model/card-data.js';
import { planKey, planKeys } from '../ui/features/plans/editor/model/plan-identity.js';
import { workspacePlanGroupStatus } from '../ui/features/plans/model/workspace-plan-groups.js';
import { planDisplayStatus, planLaneStatus, planStatusMeta } from '../ui/features/plans/model/status.js';
import type { RemoteSubPlan } from '../ui/features/plans/model/plan-types.js';

const plansPageSource = readFileSync(
  new URL('../ui/features/plans/screens/PlansPage.tsx', import.meta.url),
  'utf8',
);
const boardRootSource = readFileSync(
  new URL('../ui/features/plans/board/PlanBoard.tsx', import.meta.url),
  'utf8',
);
const boardCardSource = readFileSync(
  new URL('../ui/features/plans/board/PlanBoardCard.tsx', import.meta.url),
  'utf8',
);
const boardLaneSource = readFileSync(
  new URL('../ui/features/plans/board/PlanBoardLane.tsx', import.meta.url),
  'utf8',
);
const priorityPickerSource = readFileSync(
  new URL('../ui/features/plans/board/PlanPriorityPicker.tsx', import.meta.url),
  'utf8',
);
const boardColumnsSource = readFileSync(
  new URL('../ui/features/plans/board/model/columns.ts', import.meta.url),
  'utf8',
);
const boardKeyboardSource = readFileSync(
  new URL('../ui/features/plans/board/hooks/usePlanBoardKeyboard.ts', import.meta.url),
  'utf8',
);
const boardHydrationSource = readFileSync(
  new URL('../ui/features/plans/board/hooks/usePlanBoardCardHydration.ts', import.meta.url),
  'utf8',
);
const boardSource = [
  boardRootSource,
  boardCardSource,
  boardLaneSource,
  priorityPickerSource,
  boardColumnsSource,
  boardKeyboardSource,
  boardHydrationSource,
].join('\n');
const panelSource = readFileSync(
  new URL('../ui/features/plans/inspector/PlanPanel.tsx', import.meta.url),
  'utf8',
);
const inspectorSource = readFileSync(
  new URL('../ui/features/plans/inspector/PlanInspectorRail.tsx', import.meta.url),
  'utf8',
);
const activePlanCardSource = readFileSync(
  new URL('../ui/features/plans/inspector/ActivePlanCard.tsx', import.meta.url),
  'utf8',
);
const railGroupSource = readFileSync(
  new URL('../ui/features/plans/inspector/PlanRailGroup.tsx', import.meta.url),
  'utf8',
);
const glyphSource = readFileSync(
  new URL('../ui/features/plans/board/PlanBoardGlyphs.tsx', import.meta.url),
  'utf8',
);
const providerSource = readFileSync(
  new URL('../ui/features/plans/provider/CadenceProvider.tsx', import.meta.url),
  'utf8',
)
  + readFileSync(new URL('../ui/features/plans/runtime/usePlanCardDetails.ts', import.meta.url), 'utf8')
  + readFileSync(new URL('../ui/features/plans/runtime/usePlansIndex.ts', import.meta.url), 'utf8')
  + readFileSync(new URL('../ui/features/plans/runtime/useOrganizationMembers.ts', import.meta.url), 'utf8');
const menuSource = readFileSync(
  new URL('../ui/features/workspace/components/WorkspacePopoverMenu.tsx', import.meta.url),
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
  const body = '# T\n\nUse `exec-audiod` for **audio** and see [the doc](https://x.test).\nSecond line.';
  assert.equal(planSummaryLine(body), 'Use exec-audiod for audio and see the doc. Second line.');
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
  const summary = planSummaryLine(null);
  assert.equal(summary, '');
  assert.ok(!boardSource.includes('min-h-[calc(var(--type-caption-size)*var(--type-caption-line-height))]'));
  assert.ok(!boardSource.includes('w-3/4 rounded-pill bg-muted'), 'hydration must not paint a fake description');
});

test('an unresolved owner falls back to a real harness rather than invented person copy', () => {
  assert.ok(!boardSource.includes('ProfileGlyph'));
  assert.ok(!boardSource.includes('"Member"'));
  assert.ok(boardSource.includes('owner.name || defaultHarness.name'));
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

test('the title shares the identity line with the harness that owns the work', () => {
  const card = boardCardSource;
  assert.ok(card.includes('flex items-center gap-2.5'));
  assert.ok(card.includes('renderHarnessIcon'));
  assert.ok(card.includes("size: 'lg'"));
  assert.ok(/text-\[13px\] font-medium/.test(card), 'the title remains clear without overpowering the card');
  assert.ok(card.indexOf('renderHarnessIcon') < card.indexOf('<h3'), 'the harness icon leads the title');
  assert.ok(!/<h3[^>]*mt-1/.test(card), 'the title no longer hangs under a metadata row');
  assert.ok(!card.includes('className="flex h-5 items-center gap-1.5 type-micro"'), 'the old identity row is gone');
  assert.ok(tokenSource.includes('--type-micro-size: 10px'), 'the micro size must be a token');
  assert.ok(tokenSource.includes('@utility type-micro'), 'and exposed as a named type role');
});

test('priority and the plan key are footer metadata, never a header above the title', () => {
  const card = boardCardSource;
  const footer = card.slice(card.indexOf('border-t border-border/50 pt-2'));
  assert.ok(footer.includes('<PlanPriorityPicker plan={plan} readOnly={unavailable} />'));
  assert.ok(footer.includes('{planKey}'));
  assert.ok(footer.indexOf('<PlanPriorityPicker') < footer.indexOf('{planKey}'), 'priority directly precedes the key');
  assert.ok(card.indexOf('<h3') < card.indexOf('<PlanPriorityPicker'), 'the subject reads before its metadata');
  assert.equal(card.split('<PlanPriorityPicker').length - 1, 1, 'priority has exactly one home on the card');
});

test('the micro identifier uses the opaque contrast-safe token, not compounded muted alpha', () => {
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
  const card = boardCardSource;
  assert.ok(boardRootSource.includes('tabIndex={0}'));
  assert.ok(boardRootSource.includes('onKeyDown={onBoardKeyDown}'));
  assert.ok(boardKeyboardSource.includes('board.scrollBy({ left: step })'));
  assert.ok(card.includes('<button'), 'the card action must be native, not a button role');
  assert.ok(!card.includes('role="button"'), 'the focusable progress ring cannot be nested in a button role');
  assert.ok(card.includes('pointer-events-auto'), 'the ring must remain independently reachable');
  assert.ok(glyphSource.includes('<Tooltip content={progress.label} hasHoverIndication={false}>'));
  assert.ok(glyphSource.includes('role="img"'));
  assert.ok(glyphSource.includes('tabIndex={0}'));
  assert.ok(glyphSource.includes('event.stopPropagation()'));
});

test('priority is a persisted named-level menu, not a row of bare marks', () => {
  assert.ok(priorityPickerSource.includes('function PlanPriorityPicker'));
  assert.ok(priorityPickerSource.includes('user?.id === plan.ownerUserId'));
  assert.ok(priorityPickerSource.includes('await setPlanPriority(plan.id, priority, plan.version)'));
  assert.ok(priorityPickerSource.includes('aria-label={`Set priority to ${planPriorityLabel(priority)}`}'));
  assert.ok(priorityPickerSource.includes('role="menuitemradio"'));
  assert.ok(priorityPickerSource.includes('aria-checked={selected}'));
  assert.ok(priorityPickerSource.includes('className="flex size-5 items-center justify-center rounded-sm'));
  // Every option says its level out loud beside its mark, and the current one
  // is confirmed the way a platform menu confirms a choice.
  assert.ok(priorityPickerSource.includes('{planPriorityLabel(priority)}</span>'));
  assert.ok(priorityPickerSource.includes('<PlanPriorityGlyph priority={priority} size="sm" />'));
  assert.ok(priorityPickerSource.includes('Icon icon={CheckGlyph}'));
  assert.ok(priorityPickerSource.includes('<PlanPriorityGlyph priority={currentPriority} size="sm" />'));
  assert.ok(!priorityPickerSource.includes('className="grid grid-cols-5 gap-0.5"'), 'the icon grid is retired');
  assert.ok(!priorityPickerSource.includes('>Priority</p>'));
  assert.ok(!priorityPickerSource.includes('PRIORITY_OPTION_TONE[priority]'));
  assert.ok(!priorityPickerSource.includes('Icon icon={ChevronDownGlyph}'));
  assert.ok(!priorityPickerSource.includes('bg-danger/10 text-danger'));
  assert.ok(!priorityPickerSource.includes('bg-act/10 text-act'));
  assert.ok(!priorityPickerSource.includes('bg-agent/10 text-agent'));
  assert.ok(!priorityPickerSource.includes('opacity-0 group-hover:opacity-100 focus-visible:opacity-100'));
});

test('the priority menu is the house menu, so it cannot grow a padded square panel', () => {
  // The Astryx Popover forces 12px of content padding at a specificity a
  // utility class cannot reach, and paints its own popover surface under ours.
  // That is what turned five rows into a large square panel with no radius of
  // its own, sitting inside a second one.
  assert.ok(!priorityPickerSource.includes('@astryxdesign/core/Popover'), 'the board must not re-adopt the padded popover');
  assert.ok(!priorityPickerSource.includes('<Popover'));
  assert.ok(!priorityPickerSource.includes('bg-floating-panel'), 'the shared menu owns the floating surface');
  assert.ok(priorityPickerSource.includes('<WorkspacePopoverMenu'));
  assert.ok(priorityPickerSource.includes('width={PRIORITY_MENU_WIDTH}'));
  assert.ok(priorityPickerSource.includes('ariaLabel="Set plan priority"'));
  assert.ok(priorityPickerSource.includes('trigger={() => trigger.current}'));
  // One surface, one radius, one tight inset - the same panel as every other
  // Exec menu.
  assert.ok(menuSource.includes('rounded-card border border-border-strong bg-floating-panel p-1 shadow-floating'));
  // House row metrics, so a priority row measures like a workspace row.
  assert.ok(priorityPickerSource.includes('flex h-8 w-full items-center gap-2 rounded-sm px-2 text-left type-caption text-foreground'));
});

test('the shared menu drives single-choice rows by keyboard and opens on the current value', () => {
  assert.ok(
    menuSource.includes('[role="menuitem"]:not([disabled]),[role="menuitemradio"]:not([disabled])'),
    'a menuitemradio row must be reachable by arrow keys, not silently skipped',
  );
  assert.ok(menuSource.includes("item.getAttribute('aria-checked') === 'true'"));
  assert.ok(menuSource.includes('(checked ?? items[0])?.focus()'));
  assert.ok(menuSource.includes("['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)"));
  assert.ok(menuSource.includes("event.key === 'Escape'"));
});

test('the priority menu opens in line with the mark that summoned it', () => {
  const picker = priorityPickerSource;
  // 4px of menu padding plus a row's 8px inset, less the 3px the 14px glyph is
  // inset inside its 20px hit target: the menu's marks land under the trigger's.
  assert.ok(picker.includes('{ x: rect.left - 9, y: rect.bottom + 6 }'));
  assert.ok(picker.includes('aria-expanded={menu !== null}'));
  assert.ok(picker.includes('aria-haspopup="menu"'));
});

test('a priority level keeps a full silhouette, so no level renders as a faded icon', () => {
  // The lucide `signal-*` family draws only the lit bar, which read on a card
  // as a half-loaded glyph. The ladder now always draws three bars and dims the
  // unlit ones instead.
  assert.ok(!glyphSource.includes('PriorityLowGlyph'));
  assert.ok(!glyphSource.includes('PriorityMediumGlyph'));
  assert.ok(!glyphSource.includes('PriorityHighGlyph'));
  assert.ok(!glyphSource.includes('PriorityNoneGlyph'));
  assert.ok(!glyphSource.includes('PriorityUrgentGlyph'));
  assert.ok(glyphSource.includes('PRIORITY_BAR_GEOMETRY'));
  assert.equal((glyphSource.match(/PRIORITY_BAR_GEOMETRY = \[/g) ?? []).length, 1);
  assert.ok(glyphSource.includes('index < lit ? 1 : 0.26'), 'unlit bars stay present but quiet');
  assert.ok(glyphSource.includes('const PRIORITY_BARS: Record<PlanPriority, number>'));
  for (const level of ['none: 0', 'low: 1', 'medium: 2', 'high: 3']) {
    assert.ok(glyphSource.includes(level), `missing bar count: ${level}`);
  }
  // Two tones only: one attention family, plus danger for the one level that
  // interrupts a person.
  const tones = glyphSource.slice(glyphSource.indexOf('const PRIORITY_TONE'));
  assert.match(tones, /low:\s*['"]text-act['"]/);
  assert.match(tones, /medium:\s*['"]text-act['"]/);
  assert.match(tones, /high:\s*['"]text-act['"]/);
  assert.match(tones, /urgent:\s*['"]text-danger['"]/);
  assert.ok(!tones.includes('text-agent'), 'indigo stays reserved for agent identity');
});

test('every priority mark is optically centred, so the footer row reads level', () => {
  // A ladder hung from the box floor measures as aligned and still sits a pixel
  // low beside a 10px metadata line, which is what made the footer look off.
  const box = 14;
  const baseline = Number(/PRIORITY_BAR_BASELINE = ([\d.]+)/.exec(glyphSource)?.[1]);
  const heights = [...glyphSource.matchAll(/\{ x: [\d.]+, height: ([\d.]+) \}/g)].map((match) => Number(match[1]));
  assert.equal(heights.length, 3, 'the ladder is always three bars');
  const tallest = Math.max(...heights);
  assert.equal(baseline - tallest / 2, box / 2, 'the lit ladder is centred on the glyph box');

  const dash = /PRIORITY_BAR_DASH = \{ y: ([\d.]+), height: ([\d.]+) \}/.exec(glyphSource);
  assert.ok(dash, 'no-priority dashes must keep explicit geometry');
  assert.equal(Number(dash[1]) + Number(dash[2]) / 2, box / 2, 'the no-priority dashes share that axis');

  const tile = /<rect x="1" y="1" width="12" height="12"/.exec(glyphSource);
  assert.ok(tile, 'the urgent tile must stay centred in the same box');
});

test('creator attribution is real and the visual update age stays quiet', () => {
  const card = boardCardSource;
  assert.ok(card.includes('defaultHarness'), 'card defaults to agent attribution');
  assert.ok(card.includes('renderHarnessIcon'));
  assert.ok(card.includes('currentUser: user ? {'));
  assert.ok(card.includes("displayName: user.fullName?.trim() || user.username?.trim() || ''"));
  assert.ok(card.includes('className="sr-only">Updated </span>'));
  assert.ok(card.includes('title={`Updated ${relativeAge}`}'));
  assert.ok(card.includes('{relativeAge}'));
  assert.ok(!card.includes('text-[var(--type-hint-size)]'));
  assert.ok(!boardSource.includes('Updated {relativeAge}'));
  assert.ok(!boardSource.includes('font-medium leading-(--type-caption-line-height) tabular-nums text-foreground'));
});

test('the card provides balanced padding and subtle elevation', () => {
  const card = boardCardSource;
  assert.ok(card.includes('p-4'));
  assert.ok(card.includes('bg-card'));
  assert.ok(card.includes('hover:bg-accent/40'));
});

test('plan errors use approved safe copy and the shared Banner component', () => {
  assert.ok(boardRootSource.includes("from '@astryxdesign/core/Banner'"));
  assert.ok(boardRootSource.includes('title="Couldn\'t load plans."'));
  assert.ok(boardRootSource.includes('title="Couldn\'t refresh plans."'));
  assert.ok(!boardRootSource.includes('plansError?.message'));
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
  const order = [...boardColumnsSource.matchAll(/\{\s*id:\s*['"]([a-z_]+)['"]/g)].map((match) => match[1]);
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
  const lane = boardLaneSource;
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
    assert.ok(boardColumnsSource.includes(copy), `missing empty copy: ${copy}`);
  }
  assert.ok(!boardLaneSource.includes('EmptyState'), 'lanes must not render EmptyState art');
});

test('the repository is suppressed when a single repository is selected', () => {
  assert.match(boardRootSource, /showRepository=\{repositoryId === ['"]all['"]\}/);
});

test('the board shows only real repository provenance and no generated pull-request state', () => {
  const card = boardCardSource;
  assert.ok(card.includes('plan.branch'));
  assert.ok(card.includes('plan.repositoryName'));
  assert.ok(card.includes('RepoGlyph'));
  assert.ok(!card.includes('prMeta'));
  assert.ok(!card.includes('CreatePullRequestGlyph'));
  assert.ok(!card.includes('Merge PR'));
});

test('a card does not repeat the status glyph of the lane it already sits in', () => {
  const card = boardCardSource;
  assert.ok(!card.includes('<PlanStatusGlyph'), 'the status glyph belongs to the lane header only');
});

test('a lane has one left edge: header, cards, and empty line share the inset', () => {
  const lane = boardLaneSource;
  assert.ok(/<header className="flex h-9 shrink-0 items-center gap-1.5 px-2"/.test(lane));
  assert.ok(/overflow-y-auto px-2 pb-3/.test(lane));
  assert.ok(!/<p className="px-1 /.test(lane), 'the empty line must not add its own inset');
});

test('the card footer aligns comment, honest progress, and quiet age', () => {
  const card = boardCardSource;
  assert.ok(card.includes('flex min-w-0 items-center gap-2'));
  assert.ok(card.includes('ml-auto shrink-0 tabular-nums'));
  assert.ok(card.includes('SubPlanProgressRing'));
  assert.ok(card.includes('TaskConversationGlyph'));
  assert.ok(card.includes('shrink-0 tabular-nums'), 'the compact update age must not shrink');
  assert.ok(card.includes('className="sr-only">Updated </span>'));
  assert.ok(!card.includes('owner.name || "Member"'));
});

test('the summary exists only when real content resolves', () => {
  const summary = planSummaryLine('# Title\n\nReal body content here');
  assert.equal(summary, 'Real body content here');
  assert.ok(!boardSource.includes('min-h-[calc(var(--type-caption-size)*var(--type-caption-line-height))]'));
});

test('the progress ring shows no digit and exposes the exact count through Tooltip', () => {
  assert.ok(glyphSource.includes('<Tooltip content={progress.label} hasHoverIndication={false}>'));
  assert.ok(glyphSource.includes('aria-label={progress.label}'));
  assert.ok(!/<text/.test(glyphSource), 'no digit may be drawn inside a 12px ring');
});

test('the card aria-label carries the count, so it is not hover-only', () => {
  assert.ok(boardCardSource.includes('progress?.label'));
  assert.ok(boardCardSource.includes('aria-label={`Open checklist for ${plan.title}: ${progress.label}`}'));
  assert.ok(boardCardSource.includes('title="Open checklist"'));
});

// --- hydration contract ------------------------------------------------------

test('detail hydration is bounded and viewport-driven, not N+1 across the org', () => {
  assert.ok(providerSource.includes('const DETAIL_CONCURRENCY = 4'));
  assert.ok(boardHydrationSource.includes('IntersectionObserver'));
});

test('the final Board owns the model, controllers, and presentation', () => {
  assert.ok(boardRootSource.split('\n').length < 200, 'the final Board stays a small composition root');
  assert.match(boardRootSource, /usePlanBoardKeyboard/);
  assert.match(boardRootSource, /groupPlansForBoard/);
  assert.match(boardCardSource, /usePlanBoardCardHydration/);
  assert.doesNotMatch(
    [boardRootSource, boardCardSource, boardLaneSource, priorityPickerSource].join('\n'),
    /console\/cadence/,
    'final Board leaves cannot depend on legacy cadence modules',
  );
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

test('formatHarnessName maps known and novel coding harness identifiers to human titles', () => {
  assert.equal(formatHarnessName('codex'), 'Codex');
  assert.equal(formatHarnessName('claude_code'), 'Claude Code');
  assert.equal(formatHarnessName('pi'), 'Pi');
  assert.equal(formatHarnessName('antigravity'), 'Antigravity');
  assert.equal(formatHarnessName('copilot'), 'GitHub Copilot');
  assert.equal(formatHarnessName('qwen_code'), 'Qwen Code');
  assert.equal(formatHarnessName('custom_agent'), 'Custom Agent');
});

test('kanban card embeds real agent attribution, provenance, progress, and comments', () => {
  const card = boardCardSource;
  assert.ok(plansPageSource.includes('useReadyHarnesses()'), 'the Plans screen connects the board to local ready harnesses');
  assert.ok(card.includes('defaultHarness'), 'card defaults to an agent rather than human profile');
  assert.ok(card.includes("size: 'lg'"), 'card gives the agent mark visual weight');
  assert.ok(card.includes('plan.branch'), 'card renders branch provenance');
  assert.ok(card.includes('RepoGlyph'), 'branch uses repo glyph');
  assert.ok(!card.includes('planPrMeta'), 'a plan is not misrepresented as a pull request');
  assert.ok(card.includes('commentsCount'), 'comments counter is tracked');
  assert.ok(card.includes('TaskConversationGlyph'), 'comments use the shared recognisable glyph');
  assert.ok(card.includes('border-t border-border/50'), 'hairline separates factual metadata');
});

test('sidebar places the active plan in its status group with an in-card checklist', () => {
  assert.ok(panelSource.includes('PlanInspectorRail'), 'the final panel mounts the inspector rail');
  assert.ok(inspectorSource.includes('ActivePlanCard'), 'active plan owns one card inside its group');
  assert.ok(!inspectorSource.includes('PinnedPlan'), 'no detached current-plan region survives');
  assert.ok(inspectorSource.includes('PlanInspectorRow'), 'plan row component exists');
  assert.ok(panelSource.includes('HarnessIcon'), 'the final panel supplies the harness icon renderer');
  assert.ok(activePlanCardSource.includes('formatHarnessName'), 'active card formats harness names');
  assert.ok(activePlanCardSource.includes("size: 'lg'"), 'active card uses the larger harness mark');
  assert.ok(activePlanCardSource.includes('PlanChecklist className="border-t border-border px-2 py-1.5"'), 'checklist is inside the active card');
  assert.ok(!activePlanCardSource.includes('PlanStatusPill'), 'the status group, not a dot inside the card, communicates lifecycle');
  assert.ok(
    activePlanCardSource.indexOf('commentsCount > 0 && <span') < activePlanCardSource.indexOf('plan.branch && <>'),
    'comments begin the active card metadata line',
  );
  assert.ok(!activePlanCardSource.includes('ml-auto inline-flex shrink-0 items-center gap-1 tabular-nums'), 'comments do not float against the right edge');
});

test('workspace lifecycle grouping keeps all active plans in the three selectors', () => {
  assert.equal(workspacePlanGroupStatus({ status: 'backlog' }), 'in_progress');
  assert.equal(workspacePlanGroupStatus({ status: 'planning' }), 'in_progress');
  assert.equal(workspacePlanGroupStatus({ status: 'in_progress' }), 'in_progress');
  assert.equal(workspacePlanGroupStatus({ status: 'blocked' }), 'blocked');
  assert.equal(workspacePlanGroupStatus({ status: 'review' }), 'review');
});

test('the selected workspace lifecycle group fills and scrolls while the other selectors remain visible', () => {
  assert.ok(inspectorSource.includes('flex min-h-0 flex-1 flex-col overflow-hidden'));
  assert.ok(inspectorSource.includes('className="flex min-h-0 flex-1 flex-col"'));
  assert.ok(inspectorSource.includes('fillAvailable'));
  assert.ok(railGroupSource.includes('const fillsAvailableSpace = fillAvailable || accordion?.fillAvailable === true'));
  assert.ok(railGroupSource.includes('const fillsRail = fillsAvailableSpace && open'));
  assert.ok(railGroupSource.includes("open ? 'min-h-0 flex-1 overflow-y-auto' : 'hidden'"));
});
