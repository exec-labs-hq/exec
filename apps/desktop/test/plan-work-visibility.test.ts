/**
 * What the product is allowed to say about an agent's current task.
 *
 * The rules under test are the ones a wrong answer would violate: never name a
 * task before the agent chose it, never name a task that no longer exists, never
 * let a finished session advance or complete anything, and never write plan
 * truth from this path at all.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';

import {
  planWorkSentence,
  resolvePlanWorkContext,
  speakingConversation,
  type PlanConversation,
} from '../ui/console/cadence/plan-work-context.js';
import { parseCadenceRoute, isPlansRoute } from '../ui/console/cadence/cadence-model.js';
import type { CurrentTaskDeclaration, RemoteSubPlan } from '../ui/shared/plan-types.js';

const read = (path: string): string =>
  readFileSync(new URL(`../ui/${path}`, import.meta.url), 'utf8');

const readNative = (path: string): string =>
  readFileSync(new URL(`../src-tauri/src/${path}`, import.meta.url), 'utf8');

const readDomain = (path: string): string =>
  readFileSync(new URL(`../src-tauri/crates/exec-domain/src/${path}`, import.meta.url), 'utf8');

function task(execTaskId: string, status: RemoteSubPlan['status'], position: number): RemoteSubPlan {
  return {
    id: `sub_${execTaskId}`,
    planId: 'plan_1',
    execTaskId,
    title: `Task ${execTaskId}`,
    position,
    kind: 'implementation',
    status,
    attention: 'none',
    version: 1,
    updatedAt: '2026-09-04T00:00:00Z',
  };
}

const CHECKLIST: RemoteSubPlan[] = [
  task('T1', 'done', 0),
  task('T2', 'done', 1),
  task('T3', 'todo', 2),
  task('T4', 'todo', 3),
  task('V1', 'todo', 4),
];

function declaration(
  execTaskId: string,
  status: CurrentTaskDeclaration['status'] = 'working',
  note: string | null = null,
): CurrentTaskDeclaration {
  return { execTaskId, status, note, digest: 'd' };
}

function conversation(
  activity: PlanConversation['activity'],
  extra: Partial<PlanConversation> = {},
): PlanConversation {
  return {
    isLive: true,
    activity,
    agentDisplayName: 'Codex',
    updatedAt: 1,
    ...extra,
  };
}

function resolve(input: {
  declaration?: CurrentTaskDeclaration | null;
  conversations?: PlanConversation[];
  subPlans?: RemoteSubPlan[];
}) {
  return resolvePlanWorkContext({
    planId: 'plan_1',
    planTitle: 'Team workspace redesign',
    slug: 'team-workspace-redesign',
    subPlans: input.subPlans ?? CHECKLIST,
    declaration: input.declaration ?? null,
    conversations: input.conversations ?? [conversation('working')],
  });
}

// --- nothing to say ----------------------------------------------------------

test('an idle plan worktree with no declaration renders no strip at all', () => {
  assert.equal(resolve({ declaration: null, conversations: [conversation('idle', { isLive: false })] }), null);
  assert.equal(resolve({ declaration: null, conversations: [] }), null);
});

test('a live agent that has not chosen yet is preparation, and names no task', () => {
  const context = resolve({ declaration: null });
  assert.equal(context?.state, 'preparing');
  assert.equal(context?.currentTask, null);
  assert.equal(context?.nextTask, null, 'Next without a Current would be a guess');
  assert.match(planWorkSentence(context!), /Codex is getting the plan ready/);
  assert.doesNotMatch(planWorkSentence(context!), /T[0-9]/);
});

// --- naming a task -----------------------------------------------------------

test('a declared task is named, with the following unfinished task as Next', () => {
  const context = resolve({ declaration: declaration('T3') });
  assert.equal(context?.state, 'working');
  assert.equal(context?.currentTask?.execTaskId, 'T3');
  assert.equal(context?.nextTask?.execTaskId, 'T4');
  assert.equal(context?.completedCount, 2);
  assert.equal(context?.totalCount, 5);
  assert.equal(
    planWorkSentence(context!),
    'Team workspace redesign / T3 Task T3 · Codex working',
  );
});

test('Next skips finished work rather than pointing at it', () => {
  const context = resolve({
    declaration: declaration('T3'),
    subPlans: [task('T3', 'todo', 0), task('T4', 'done', 1), task('V1', 'todo', 2)],
  });
  assert.equal(context?.nextTask?.execTaskId, 'V1');
});

test('the last task has no Next', () => {
  const context = resolve({ declaration: declaration('V1') });
  assert.equal(context?.nextTask, null);
});

test('a blocked declaration carries its note and never reads as progress', () => {
  const context = resolve({ declaration: declaration('T3', 'blocked', 'needs API credentials') });
  assert.equal(context?.state, 'blocked');
  assert.equal(context?.blockedNote, 'needs API credentials');
  assert.match(planWorkSentence(context!), /Blocked · needs API credentials/);
});

// --- refusing to lie ---------------------------------------------------------

test('a declared task that is gone from the plan falls back to preparation', () => {
  const context = resolve({ declaration: declaration('T9') });
  assert.equal(context?.drifted, true);
  assert.equal(context?.currentTask, null, 'a task that no longer exists must not be named');
  assert.equal(context?.state, 'preparing');
  assert.match(planWorkSentence(context!), /The plan changed/);
});

test('a declaration cannot un-finish a task the evidence rule already settled', () => {
  const context = resolve({ declaration: declaration('T1') });
  assert.equal(context?.currentTask, null);
  assert.equal(context?.state, 'preparing');
});

test('a session that ended stops being live without completing or advancing anything', () => {
  const context = resolve({
    declaration: declaration('T3'),
    conversations: [conversation('working', { isLive: false })],
  });
  assert.equal(context?.state, 'stopped');
  assert.equal(context?.currentTask?.execTaskId, 'T3', 'the task keeps its identity');
  assert.equal(context?.completedCount, 2, 'nothing became complete');
  assert.match(planWorkSentence(context!), /Agent stopped/);
});

test('an ended turn is idle, and only a real pending request needs your input', () => {
  // These must not collapse into one state. Saying "needs your input" after an
  // ordinary finished turn invents a question nobody asked; saying "idle" while
  // an approval is pending hides a real one.
  const idle = resolve({ declaration: declaration('T3'), conversations: [conversation('idle')] });
  assert.equal(idle?.state, 'idle');
  assert.match(planWorkSentence(idle!), /Codex is idle/);
  assert.doesNotMatch(planWorkSentence(idle!), /needs your input/);

  const asking = resolve({
    declaration: declaration('T3'),
    conversations: [conversation('needs_attention')],
  });
  assert.equal(asking?.state, 'waiting');
  assert.match(planWorkSentence(asking!), /Codex needs your input/);

  const preparing = resolve({
    declaration: declaration('T3'),
    conversations: [conversation('preparing')],
  });
  assert.equal(preparing?.state, 'working');
});

// --- several conversations in one worktree -----------------------------------

test('the busiest live conversation speaks for the worktree, and a dead one never does', () => {
  assert.equal(
    speakingConversation([conversation('idle'), conversation('working')])?.activity,
    'working',
  );
  assert.equal(
    speakingConversation([conversation('working', { isLive: false }), conversation('idle')])
      ?.activity,
    'idle',
    'an ended conversation cannot be the one advancing the plan',
  );
  assert.equal(speakingConversation([conversation('working', { isLive: false })]), null);
  assert.equal(speakingConversation([]), null);

  // Same activity: the most recent one wins, so the answer is stable rather than
  // dependent on index order.
  assert.equal(
    speakingConversation([
      conversation('working', { agentDisplayName: 'Old', updatedAt: 1 }),
      conversation('working', { agentDisplayName: 'New', updatedAt: 2 }),
    ])?.agentDisplayName,
    'New',
  );
});

test('the named agent is the one doing the work, not whichever came first', () => {
  const context = resolve({
    declaration: declaration('T3'),
    conversations: [
      conversation('idle', { agentDisplayName: 'Claude', updatedAt: 9 }),
      conversation('working', { agentDisplayName: 'Codex', updatedAt: 1 }),
    ],
  });
  assert.equal(context?.agentLabel, 'Codex');
  assert.match(planWorkSentence(context!), /Codex working/);
});

// --- boundaries this feature must not cross ----------------------------------

test('naming a current task never writes plan truth', () => {
  for (const path of [
    'console/cadence/plan-work-context.ts',
    'console/cadence/usePlanWorkContext.tsx',
    'console/PlanWorkStrip.tsx',
  ]) {
    const source = read(path);
    assert.doesNotMatch(source, /observeTask|planObserve|setSubPlanStatus/, path);
    assert.doesNotMatch(source, /invokeFinite/, `${path} must go through typed IPC only`);
  }
  // Exactly one surface may settle a task, and it is the plan surface a person
  // opened on purpose - never the passive act of looking at a workspace.
  assert.match(read('console/cadence/PlanPanel.tsx'), /execIngest/);
});

test('the visibility hook never reaches task-completion ingest or Observe', () => {
  const hook = read('console/cadence/usePlanWorkContext.tsx');
  assert.doesNotMatch(
    hook,
    /ingestPlanProgress|execIngest|observeTask/,
    'reading current work must remain independent from checkbox and evidence reconciliation',
  );
});

test('liveness and agent identity never come from open tabs', () => {
  // Dismissing a chat tab detaches a view and explicitly does not end the
  // session (`chatTabDismissal` in workspace-tabs.ts), so anything derived from
  // `workspaceTabs` reports a running agent as stopped when someone tidies up.
  const composition = read('console/main.tsx');
  const start = composition.indexOf('const planWorkContext');
  const resolver = composition.slice(start, composition.indexOf('});', start));
  assert.doesNotMatch(resolver, /workspaceTabs|harnessConversationStates/);
  assert.match(resolver, /threadId: activeThreadId/);

  // One reader of current Host-epoch sessions, shared by the workspace and Run, so
  // "an agent is running here" cannot mean two different things.
  assert.match(
    read('console/cadence/plan-conversations.ts'),
    /listCurrentHarnessConversations/,
  );
  for (const path of [
    'console/cadence/usePlanWorkContext.tsx',
    'console/main.tsx',
  ]) {
    assert.match(read(path), /readPlanConversations/, path);
  }
});

test('liveness comes from current Host sessions, never conversation history or the restore pointer', () => {
  const source = read('console/cadence/plan-conversations.ts');
  assert.match(source, /listCurrentHarnessConversations/);
  assert.match(source, /isLive: true/);
  assert.doesNotMatch(source, /listHarnessConversationPage|nextCursor|MAX_PAGES/);
  assert.doesNotMatch(source, /isLive:\s*item\.isActive/);
});

test('a second Run is refused while the first agent is still working', () => {
  const admission = read('console/cadence/plan/plan-implementation-admission.ts');
  // One declaration file per plan means two agents would overwrite each other's
  // answer, so the worktree claim alone is not enough.
  assert.match(admission, /PlanImplementationAlreadyRunningError/);
  const guard = admission.slice(
    admission.indexOf('const resolved = await ports.resolveExistingWorktree'),
    admission.indexOf('await ports.claimWorktree'),
  );
  assert.match(guard, /hasActiveSession/, 'the refusal must come before anything is claimed');
});

test('the transcript keeps its task marker across a conversation switch', () => {
  // Two effects meant the reset could run after the capture on the render that
  // switched conversation, and with a stable currentTask the capture never ran
  // again. One piece of state, carrying its own conversation id, cannot.
  const source = read('console/HarnessThreadView.tsx');
  assert.doesNotMatch(
    source,
    /useEffect\(\(\) => setTaskMarkers\(\[\]\), \[conversationId\]\)/,
    'marker reset must not be a second effect racing the capture',
  );
  assert.match(source, /markerState\.conversationId === conversationId/);
  assert.match(
    source,
    /\}, \[conversationId, currentTaskId, currentTaskTitle\]\)/,
    'capture must re-run for a new conversation and depend on task identity, not object identity',
  );
});

test('nothing keeps a process-global cache of every plan ever opened', () => {
  assert.equal(
    existsSync(new URL('../ui/console/cadence/plan-progress-ingest.ts', import.meta.url)),
    false,
    'the coalescer existed to dedupe two ingest callers; with one caller it was only an unbounded map',
  );
});

test('the declaration is never committed', () => {
  const source = [
    readDomain('exec/current_task/types.rs'),
    readDomain('exec/current_task/storage.rs'),
  ].join('\n');
  assert.match(source, /CURRENT_TASK_IGNORE_RULE: &str = "plans\/\*\/progress\/current-task"/);
  // The rule is installed from the worktree root, never from a lexically joined
  // `.exec`: a symlink there would put the ignore file outside the repository.
  assert.match(source, /ensure_ignore_rule\(root, CURRENT_TASK_IGNORE_RULE\)/);
  assert.doesNotMatch(source, /ensure_ignore_rule\(&root\.join/);
});

test('the transcript gains one delimiter and no live state in scrollback', () => {
  const source = read('console/HarnessThreadView.tsx');
  assert.match(source, /role="separator"/);
  // One marker per task id, recorded once.
  assert.match(source, /base\.some\(\(marker\) => marker\.execTaskId === currentTaskId\)/);
  // The delimiter renders the task only. A state or count here would be frozen
  // at the moment it was written and wrong forever after.
  const delimiter = source.slice(
    source.indexOf('function TaskDelimiter'),
    source.indexOf('interface HarnessThreadViewProps'),
  );
  assert.doesNotMatch(delimiter, /working|blocked|stopped|completedCount|agentLabel/);
});

// --- Plans home --------------------------------------------------------------

test('Plans is one organization destination and plan detail is workspace-only', () => {
  // Board is the default: lifecycle is what the collection is opened to read.
  assert.deepEqual(parseCadenceRoute('plans'), { kind: 'plans', view: 'board' });
  assert.deepEqual(parseCadenceRoute('kanban'), { kind: 'plans', view: 'board' });
  assert.deepEqual(parseCadenceRoute('artifacts'), { kind: 'plans', view: 'list' });
  assert.equal(parseCadenceRoute('cadence-plan:plan_1'), null);
  assert.deepEqual(parseCadenceRoute('archived-plan:plan_1'), { kind: 'archived-plan', planId: 'plan_1' });
  assert.equal(parseCadenceRoute('nonsense'), null);

  for (const route of ['plans', 'artifacts', 'kanban']) assert.ok(isPlansRoute(route), route);
  assert.equal(isPlansRoute('home'), false);
});

test('Plans route aliases accept only own keys, never Object prototype properties', () => {
  for (const route of ['constructor', 'toString', '__proto__']) {
    assert.equal(isPlansRoute(route), false, route);
    assert.equal(parseCadenceRoute(route), null, route);
  }
});

test('the sidebar has exactly one plan destination and highlights it for every alias', () => {
  const sidebar = read('console/Sidebar.tsx');
  assert.match(sidebar, /isPlansRoute\(activePage\)/);
  // The label may be followed by a count of what is waiting on this
  // destination, exactly as Loops is, so the row is allowed to carry an
  // expression after its text.
  assert.match(sidebar, />\s*Plans\s*[<{]/);
  assert.doesNotMatch(sidebar, />\s*Kanban\s*</);
  assert.doesNotMatch(sidebar, />\s*Artifacts\s*</);
});

test('one page header serves both views, and the control slot never shows both controls', () => {
  const page = read('console/cadence/PlansPage.tsx');
  assert.equal(page.match(/<PageHeader/g)?.length, 1);
  assert.match(page, /view === "list" \? \(\s*<TextInput/);
  assert.match(page, /<SegmentedControl\s+label="Plan view"/);
  for (const body of ['console/cadence/PlanListBody.tsx', 'console/cadence/PlanBoardBody.tsx']) {
    assert.doesNotMatch(read(body), /PageHeader/, `${body} must not own a page header`);
  }
});

test('a cached list is never blanked by a refresh failure', () => {
  const list = read('console/cadence/PlanListBody.tsx');
  assert.match(list, /plansStatus === "error" && plans\.length === 0/);
  assert.match(list, /Showing the last known plans\./);
});

test('no plan surface draws a status mark with a font-dependent character', () => {
  for (const path of [
    'console/cadence/PlanPanel.tsx',
    'console/cadence/PlanListBody.tsx',
    'console/cadence/PlanBoardBody.tsx',
    'console/PlanWorkStrip.tsx',
  ]) {
    assert.doesNotMatch(read(path), /[\u25CB\u25D0\u25CF\u25C9\u2298]/, `${path} must use plan-glyphs`);
  }
});

test('plan list rows render coding harness icon, priority, and rich plan metadata', () => {
  const list = read('console/cadence/PlanListBody.tsx');
  assert.match(list, /<HarnessIcon/);
  assert.match(list, /<PriorityPicker/);
  assert.match(list, /<SubPlanProgressRing/);
  assert.match(list, /TaskConversationGlyph/);
  assert.match(list, /planKeys/);
});

// --- workspace Plan tab visibility -------------------------------------------

test('the Plan tab is resolved from the checkout, not only from a recorded binding', () => {
  const provider = read('console/cadence/CadenceProvider.tsx');

  // A binding row exists only when this device started the work, and recovery
  // deliberately drops a plan found in two worktrees, so a person can be
  // working inside a plan that has no row at all.
  assert.match(provider, /execScanWorktreePlans/);
  const resolver = provider.slice(
    provider.indexOf('const getPlanByThread'),
    provider.indexOf('// --- card detail hydration'),
  );
  assert.match(resolver, /worktreePlans\.filter/, 'the checkout must be consulted');
  assert.match(
    resolver,
    /if \(checkedOut\.length !== 1\) return null;/,
    'two plans in one worktree is ambiguous and must resolve to nothing',
  );
  assert.match(resolver, /candidate\.slug === found\.slug/, 'a manifest-less checkout resolves by slug');
  assert.match(resolver, /\[bindings, worktreePlans, plans\]/, 'the tab must appear when the index lands');
});

test('a listed binding carries the slug the Plan panel needs to read files', () => {
  // Worktree discovery is served by execd; the binding listing lives in its
  // dispatch. The `list` arm must resolve the slug rather than leave it None.
  const source = readFileSync(
    new URL('../src-tauri/crates/exec-daemon/src/dispatch/exec/worktrees.rs', import.meta.url),
    'utf8',
  );
  const listed = source.slice(
    source.indexOf('pub(super) fn list('),
    source.indexOf('pub(super) fn scan('),
  );
  // `slug: None` left the panel pointing at nothing.
  assert.doesNotMatch(listed, /slug: None/);
  assert.match(listed, /resolve_plan_slug/);
});

test('PlanWorkStrip provides a close button allowing dismissal of the banner', () => {
  const strip = read('console/PlanWorkStrip.tsx');
  const main = read('console/main.tsx');

  assert.match(strip, /onDismiss\?: \(\) => void/);
  assert.match(strip, /aria-label="Dismiss plan work banner"/);
  assert.match(strip, /<Icon icon=\{XGlyph\}/);
  assert.match(strip, /onDismiss\(\)/);

  assert.match(main, /dismissPlanWorkStrip/);
  assert.match(main, /!dismissedPlanWorkStripIds\.has\(planWorkContext\.planId\)/);
});
