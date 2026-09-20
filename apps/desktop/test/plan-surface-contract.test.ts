/**
 * Structural guarantees for the plan detail surface.
 *
 * These read source rather than render it, because what they protect is
 * ownership and absence: one write path, no native menus, no font-dependent
 * glyphs, and a composition root that cannot quietly grow back into the
 * 811-line component it replaced.
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';

const editorDirectory = new URL('../ui/features/goals/editor/', import.meta.url);
const readEditor = (name: string): string => readFileSync(new URL(name, editorDirectory), 'utf8');
const composerDirectory = new URL('../ui/features/goals/editor/composer/', import.meta.url);
const readComposer = (name: string): string => readFileSync(new URL(name, composerDirectory), 'utf8');
const brainstormDirectory = new URL('../ui/features/goals/editor/', import.meta.url);
const readBrainstorm = (name: string): string => readFileSync(new URL(name, brainstormDirectory), 'utf8');
/**
 * Plan runtime lives in the final feature directory.
 */
const finalPlanSourcePaths: Record<string, string> = {
  'PlanComments.tsx': 'components/PlanComments.tsx',
  'PlanContents.tsx': 'components/PlanContents.tsx',
  'PlanProperties.tsx': 'components/PlanProperties.tsx',
  'plan-agent-context.ts': 'runtime/plan-agent-context.ts',
  'plan-append.ts': 'model/plan-append.ts',
  'plan-draft-writer.ts': 'hooks/plan-draft-writer.ts',
  'plan-facts.ts': 'model/plan-facts.ts',
  'plan-notes-writer.ts': 'model/plan-notes-writer.ts',
  'plan-status.ts': 'model/plan-status.ts',
  'plan-targeted-fix.ts': 'runtime/plan-targeted-fix.ts',
  'useOpenCommentsRunToast.ts': 'hooks/useOpenCommentsRunToast.ts',
  'usePlanComments.ts': 'hooks/usePlanComments.ts',
  'usePlanDocument.ts': 'hooks/usePlanDocument.ts',
  'usePlanOutline.ts': 'hooks/usePlanOutline.ts',
  'usePlanPublish.ts': 'hooks/usePlanPublish.ts',
  'usePlanReadingPosition.ts': 'hooks/usePlanReadingPosition.ts',
  'usePlanReview.ts': 'hooks/usePlanReview.ts',
  'usePlanRun.ts': 'hooks/usePlanRun.ts',
  'usePlanTerminalAgent.ts': 'hooks/usePlanTerminalAgent.ts',
};
const readPlanSource = (name: string): string =>
  readEditor(finalPlanSourcePaths[name]!);
const inspectorDirectory = new URL('../ui/features/goals/inspector/', import.meta.url);
const readInspector = (name: string): string => readFileSync(new URL(name, inspectorDirectory), 'utf8');
const commentDirectory = new URL('../ui/features/goals/editor/comments/', import.meta.url);
const readComment = (name: string): string => readFileSync(new URL(name, commentDirectory), 'utf8');
const readCommentCard = (): string => [
  readComment('PlanCommentCard.tsx'),
  readComment('hooks/usePlanCommentCardController.ts'),
  readComment('components/PlanCommentActions.tsx'),
  readComment('components/PlanCommentBody.tsx'),
  readComment('components/PlanCommentReply.tsx'),
  readComment('components/PlanCommentReplyComposer.tsx'),
].join('\n');
/**
 * Source with comments removed. Absence checks must look at what the surface
 * renders, not at prose explaining why it no longer renders it.
 */
const navigationSource = readFileSync(
  new URL('../ui/app/console/navigation/useConsoleNavigation.ts', import.meta.url),
  'utf8',
);
const taskRuntimeSource = readFileSync(
  new URL('../ui/features/tasks/hooks/useTaskRuntime.ts', import.meta.url),
  'utf8',
);
const agentTurnSource = (): string => [
  readFileSync(
    new URL('../ui/features/conversations/transcript/runtime/agent-turn.ts', import.meta.url),
    'utf8',
  ),
  readFileSync(
    new URL('../ui/features/conversations/transcript/runtime/plan-turn-scope.ts', import.meta.url),
    'utf8',
  ),
  readFileSync(
    new URL('../ui/features/conversations/transcript/model/agent-turn.ts', import.meta.url),
    'utf8',
  ),
].join('\n');
/** Comment-stripped source from the final feature directory. */
const stripComments = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const readCode = (name: string): string => stripComments(name === 'PlanEditorPage.tsx'
  ? [
    readEditor('PlanEditorPage.tsx'),
    readEditor('hooks/usePlanEditorController.ts'),
    readEditor('components/PlanEditorCanvas.tsx'),
    readEditor('components/PlanEditorInspector.tsx'),
    readEditor('components/PlanEditorFailure.tsx'),
  ].join('\n')
  : name === 'PlanComposer.tsx'
    ? [
      readComposer('PlanComposer.tsx'),
      readComposer('components/PlanComposerSelectorRow.tsx'),
      readComposer('components/PlanComposerInput.tsx'),
      readComposer('components/PlanComposerRecovery.tsx'),
      readComposer('hooks/usePlanComposerAttachments.ts'),
      readComposer('hooks/usePlanComposerPicker.ts'),
      readComposer('model/presentation.ts'),
    ].join('\n')
  : name === 'usePlanBrainstorm.ts'
    ? [
      readBrainstorm('hooks/usePlanBrainstormSession.ts'),
      readBrainstorm('hooks/usePlanBrainstorm.ts'),
      readBrainstorm('runtime/brainstorm-prompt.ts'),
      readBrainstorm('model/brainstorm.ts'),
    ].join('\n')
  : [
    'PlanRunModal.tsx',
    'PlanContentsMenu.tsx',
    'PlanDocument.tsx',
    'PlanHeader.tsx',
    'PlanProposal.tsx',
    'PlanCommentsPanel.tsx',
    'PlanRail.tsx',
  ].includes(name)
    ? readEditor(`components/${name}`)
  : name === 'PlanSkeleton.tsx'
    ? readFileSync(new URL('../ui/features/goals/screens/PlanSkeleton.tsx', import.meta.url), 'utf8')
  : readPlanSource(name));
const planFiles = Object.keys(finalPlanSourcePaths);

test('exactly one module writes plan.md', () => {
  const writers = planFiles.filter((name) => readPlanSource(name).includes('execWritePlan('));
  assert.deepEqual(
    writers,
    ['usePlanDocument.ts'],
    'a second writer means two opinions about what is on disk',
  );
});

test('final Plan runtime owns its implementation', () => {
  for (const ownerPath of Object.values(finalPlanSourcePaths)) {
    const owner = readEditor(ownerPath);
    assert.doesNotMatch(owner, /console\/(?:cadence\/plan|editor|navigation)/,
      `${ownerPath} must not depend on a Console implementation`);
  }

  const document = readEditor('components/PlanDocument.tsx');
  assert.match(document, /workspace\/documents\/canvas\/public\.js/,
    'Plan document rendering uses the final Canvas port');
  assert.match(document, /workspace\/documents\/markdown\/public\.js/,
    'Plan document rendering uses the final Markdown port');
});

test('the composition root holds no IO', () => {
  const source = readEditor('PlanEditorPage.tsx');
  for (const forbidden of ['execWritePlan', 'execPublish', 'execReadPlan', 'execReindex']) {
    assert.ok(!source.includes(`${forbidden}(`), `${forbidden} must live in a hook, not the root`);
  }
});

test('the composition root stays small enough to read in one sitting', () => {
  // The ceiling moved from 300 to 320 when comment threads shipped: the root
  // gained one surface to compose (the rail's comment column) and one handoff
  // to own (a thread becoming a composer prompt). Everything that grew with
  // that feature - thread assembly, the notes projection, the card, the
  // document binding - lives in its own module, which is why the root grew by
  // a dozen lines rather than a hundred. Raise this again only alongside the
  // same evidence.
  //
  // It moved from 320 to 325 when multi-harness review shipped, on the same
  // evidence and for three lines: one import, one hook call, one prop. The
  // reviewer selection, its persistence, the submission, the progress rows,
  // the comment list, and the history all live in `usePlanReview` and
  // `PlanReviewGroup`, so a feature that added four states to the rail cost
  // the root almost nothing.
  //
  // It moved from 325 to 345 when universal file attachments shipped: the root
  // gained one import, one attachment state, two handlers, and one prop to
  // keep file references alongside the prompt. The drag, paste, and path
  // extraction lives in `prompt-attachments.ts` and `PlanComposer`, so the root
  // grew by a dozen lines rather than a hundred.
  //
  // It moved from 345 to 365 for the Plan Canvas rebuild, on the same evidence
  // and for about sixteen lines: one derived plan key, one outline hook call,
  // one Contents element passed to the header, and four props handed to the
  // rail. That change replaced the document engine, removed a fifteen-button
  // toolbar, moved navigation into the rail, and rebuilt Properties - and all
  // of it lives in `editor/canvas`, `usePlanOutline`, `PlanProperties`,
  // `PlanContents`, and `PlanContentsMenu`. A feature of that size costing the
  // root sixteen lines is the composition boundary working.
  //
  // It moved from 365 to 370 when the plan gained a rendered Preview, for four
  // lines: one preview handle, one mode hook, and two props. The renderer, the
  // toolbar, the mode rule, and the navigation that follows whichever half is
  // on screen live in `MarkdownPreview`, `DocumentToolbar`,
  // `usePlanDocumentMode`, and `usePlanOutline`.
  // It moved from 370 to 375 when plan drafts moved into SQLite, then to 378 as
  // the editor was decoupled from the worktree binding (an unbound plan is
  // still writable) and the header became one command line that also hosts the
  // formatting controls (it now takes the canvas and read-only state). Session
  // ownership and policy enforcement remain outside the root.
  // It moved from 378 to 420 when a plan could be discussed with a Terminal
  // agent, for about forty lines: two props, one hook call, one send branch,
  // one released selection, and one enriched handoff. Aiming, delivery, the
  // failure message, and every byte of prompt text live in
  // `usePlanTerminalAgent` and `plan-agent-context`, so the root only chooses a
  // destination and clears the draft once a message has gone.
  const lines = readEditor('PlanEditorPage.tsx').split('\n').length;
  assert.ok(lines < 200, `composition root is ${lines} lines; it must remain a bounded composition seam`);
});

test('the final editor owns composition and control flow', () => {
  const root = readEditor('PlanEditorPage.tsx');
  const controller = readEditor('hooks/usePlanEditorController.ts');
  const canvas = readEditor('components/PlanEditorCanvas.tsx');
  const inspector = readEditor('components/PlanEditorInspector.tsx');

  assert.match(root, /usePlanEditorController/);
  assert.match(root, /<PlanEditorCanvas controller=\{controller\}/);
  assert.match(root, /createPortal\(inspector, props\.inspectorHost\)/);
  assert.ok(controller.trimEnd().split('\n').length <= 250);
  assert.match(controller, /useLeaveGuard\(requestLeavePlan\)/);
  assert.match(canvas, /<PlanDocument/);
  assert.match(inspector, /<PlanRail/);
});

test('the final editor owns its presentation leaves', () => {
  const entries = [
    'PlanRunModal.tsx',
    'PlanContentsMenu.tsx',
    'PlanDocument.tsx',
    'PlanHeader.tsx',
    'PlanProposal.tsx',
    'PlanCommentsPanel.tsx',
    'PlanRail.tsx',
  ];
  const leaves = entries.map((name) => readEditor(`components/${name}`));
  const root = readEditor('PlanEditorPage.tsx');
  const canvas = readEditor('components/PlanEditorCanvas.tsx');
  const inspector = readEditor('components/PlanEditorInspector.tsx');

  for (const leaf of leaves) assert.ok(leaf.split('\n').length < 200);
  assert.match(root, /from '.\/components\/PlanRunModal\.js'/);
  for (const source of [canvas, inspector]) {
    assert.doesNotMatch(source, /console\/cadence\/plan\/(?:PlanContentsMenu|PlanDocument|PlanHeader|PlanProposal|PlanCommentsPanel|PlanRail)/);
  }
});

test('the final brainstorm owns cancellation and result fencing', () => {
  const root = readBrainstorm('hooks/usePlanBrainstorm.ts');
  const session = readBrainstorm('hooks/usePlanBrainstormSession.ts');

  assert.ok(root.split('\n').length < 200);
  assert.ok(session.split('\n').length < 200);
  assert.match(root, /pendingStartRef\.current = pendingStart/);
  assert.match(root, /if \(pendingStart\.cancelled === ['"]abandoned['"]\)/);
  assert.match(session, /await handle\.stop\(\)/);
});

test('no native select survives on the plan surface', () => {
  for (const name of planFiles) {
    assert.ok(!/<select\b/.test(readCode(name)), `${name} still renders a native select`);
  }
});

test('no font-dependent text glyph survives on the plan surface', () => {
  for (const name of planFiles) {
    const source = readCode(name);
    for (const glyph of ['◆', '◇', '◐', '○']) {
      assert.ok(!source.includes(glyph), `${name} still renders the text glyph ${glyph}`);
    }
  }
});

test('there is no Save draft button', () => {
  for (const name of planFiles) {
    assert.ok(!readCode(name).includes('Save draft'), `${name} still offers a manual draft save`);
  }
});

test('the surface holds the shell-wide leave gate', () => {
  // Guarding only the surface's own buttons left Back, Forward, the sidebar and
  // core-driven routes able to unmount a dirty draft. The gate must live where
  // navigation lives.
  const page = readCode('PlanEditorPage.tsx');
  assert.ok(page.includes('useLeaveGuard('), 'the plan surface must hold the gate');
  // Both things that can be lost by unmounting: unsaved typing, and a turn
  // whose editor owns its undo transaction.
  assert.ok(page.includes('brainstorm.requestLeave()'), 'a live turn must not outlive the surface');
  assert.ok(page.includes('document.requestLeave()'), 'unsaved typing must not be discarded');
  assert.ok(page.includes('onBeforeImplementation'), 'Run must settle the page before direct workspace navigation');

  const shell = stripComments(navigationSource);
  for (const entry of ['const navigate =', 'const goBack =', 'const goForward =']) {
    const start = shell.indexOf(entry);
    assert.ok(start > 0, `${entry} must exist`);
    // Bound the window to this declaration. A fixed-width slice bleeds into the
    // next function, which is how this test first passed against a regression.
    const rest = shell.slice(start + entry.length);
    const nextDeclaration = rest.search(/\n  (?:const|function) /);
    const body = nextDeclaration === -1 ? rest : rest.slice(0, nextDeclaration);
    // A call, not a mention: naming it in a dependency array is not asking.
    assert.ok(body.includes('withLeaveGuard('), `${entry.trim()} must ask before unmounting`);
  }
});

test('the right plan rail does not duplicate the checklist', () => {
  const rail = readCode('PlanRail.tsx');
  assert.ok(!rail.includes('title="Checklist"'));
  assert.ok(!rail.includes('PlanRailSubsection'));
  assert.ok(!rail.includes('PlanRailEmpty'));
  assert.ok(!rail.includes('SubPlanStatusGlyph'));
});

test('the rail keeps only useful plan metadata under Properties', () => {
  const rail = readCode('PlanRail.tsx');
  const comments = readCode('PlanComments.tsx');
  const railGroup = stripComments(readInspector('PlanRailGroup.tsx'));
  assert.ok(comments.includes('title="Comments"'));
  assert.ok(rail.includes('title="Properties"'));
  assert.ok(rail.includes('title="AI Reviews"'));

  const propertiesStart = rail.indexOf('title="Properties"');
  const commentsStart = rail.indexOf('{comments}');
  const aiReviewsStart = rail.indexOf('title="AI Reviews"');
  assert.ok(
    propertiesStart >= 0 && commentsStart > propertiesStart && aiReviewsStart > commentsStart,
    'Properties, Comments, then AI Reviews is the rail order',
  );
  const properties = rail.slice(propertiesStart, aiReviewsStart);
  assert.ok(!properties.includes('title="Checklist"'), 'the right rail must not duplicate the checklist');
  assert.ok(!properties.includes('label="Sharing"'), 'the sidebar does not show an unneeded sharing check');
  assert.ok(!properties.includes('title="Pull Requests"'), 'the empty pull-request subsection is removed');
  assert.ok(!properties.includes('No linked pull requests yet.'), 'the empty-state copy is removed with its section');
  assert.ok(!readCode('usePlanPublish.ts').includes('execPlanGitPropagation'), 'the sidebar no longer asks native code for unrendered sharing state');

  const topLevelGroups = [rail, comments].flatMap((source) => source.match(/<PlanRailGroup\b/g) ?? []);
  assert.equal(topLevelGroups.length, 3, 'Properties, Comments, AI Reviews');
  assert.match(rail, /const propertiesKey = `plan:\$\{plan\.id\}:properties`/);
  assert.match(rail, /storageKey=\{propertiesKey\} title="Properties"/);
  assert.match(comments, /storageKey=\{`plan:\$\{planId\}:comments`\}[\s\S]*title="Comments"/);
  assert.match(rail, /storageKey=\{`plan:\$\{plan.id\}:ai-reviews`\}[\s\S]*title="AI Reviews"/);

  // All three share one open slot. A 300px column has room for one group at a
  // time; three open at once turned the rail into a scroll of its own, which is
  // the state where nothing is findable.
  assert.ok(!comments.includes('defaultOpen'), 'the comment column takes its state from the accordion');
  const accordionStart = rail.indexOf('<PlanRailAccordion');
  assert.ok(accordionStart >= 0 && accordionStart < propertiesStart, 'Properties shares the accordion slot');
  assert.ok(rail.indexOf('{comments}') > accordionStart, 'Comments shares the accordion slot');
  assert.ok(rail.indexOf('title="AI Reviews"') > accordionStart, 'AI Reviews shares the accordion slot');
  assert.match(rail, /<PlanRailAccordion[\s\S]*defaultOpenKey=\{propertiesKey\}[\s\S]*fillAvailable/,
    'Properties holds the open slot on load and its body gets the rail scroll region');
  assert.ok(rail.includes('overflow-hidden border-l border-border bg-sidebar/45'),
    'the rail itself never pushes its selector headers off-screen');
  assert.ok(rail.includes('className="flex min-h-0 flex-1 flex-col"'),
    'the accordion is the flex parent that holds the open body above its sibling selectors');
  assert.ok(railGroup.includes('fillAvailable: boolean'),
    'the shared accordion explicitly exposes its fill-and-scroll state to each group');
  assert.ok(railGroup.includes('const fillsAvailableSpace = fillAvailable || accordion?.fillAvailable === true'),
    'every selected Canvas rail group uses the one available scroll region');

  // Repository and plan key are in the header breadcrumb, one glance away. A
  // narrow column must not spend rows restating what is already on screen.
  const railProperties = readCode('PlanProperties.tsx');
  assert.ok(!railProperties.includes('label="Repository"'), 'the repository is in the header breadcrumb');
  assert.ok(!railProperties.includes('label="Key"'), 'the plan key is in the header breadcrumb');
  assert.ok(!railProperties.includes('label="Confirmed"'), 'confirmation is a transition, reported by the header status slot');
  assert.ok(
    railGroup.includes('useState(() => readOpen(storageKey, defaultOpen))'),
    'a standalone group reads its remembered state before the first paint',
  );
  assert.ok(railGroup.includes('Record<string, unknown>'), 'the explicit preference map records both open and closed states');
  assert.match(railGroup, /transition-\[grid-template-rows\].*duration-\(--duration-medium\)/);
  const headerClasses = railGroup.match(/type-hint normal-case tracking-normal/g) ?? [];
  assert.equal(headerClasses.length, 2, 'rail headers must preserve their requested title case');
});

test('the Comments header exposes only unresolved discussion count before opening', () => {
  const comments = readCode('PlanComments.tsx');
  const page = readCode('PlanEditorPage.tsx');
  const runToast = readCode('useOpenCommentsRunToast.ts');
  const styles = readFileSync(new URL('../ui/styles/index.css', import.meta.url), 'utf8');
  assert.match(
    comments,
    /const openCommentCount = threads\.filter\(\(thread\) => !thread\.isResolved\)\.length;/,
    'the header count must match the unresolved discussions it blocks',
  );
  assert.match(
    comments,
    /openCommentCount > 0 \?\s*\(\s*<span[\s\S]*aria-label=\{`\$\{openCommentCount\} open comment thread[\s\S]*bg-primary[\s\S]*text-primary-foreground[\s\S]*>\s*\{openCommentCount\}[\s\S]*: undefined/,
    'a compact accessible badge appears only when an unresolved discussion exists',
  );
  assert.match(page, /const openCommentCount = comments\.threads\.filter\(\(thread\) => !thread\.isResolved\)\.length;/);
  assert.match(page, /useOpenCommentsRunToast\(planId, openCommentCount\)/);
  assert.match(runToast, /useToast\(\)/, 'Run refusals use the shared non-blocking notification surface');
  assert.match(
    runToast,
    /className: "plan-run-blocked-toast"[\s\S]*createElement\(Icon, \{ icon: "info", size: "sm", color: "inherit" \}\)[\s\S]*`Resolve \$\{openCommentCount\} open \$\{noun\} before running this plan\.`/,
    'the toast carries an informational icon and names the open-comment work that blocks Run',
  );
  assert.match(runToast, /type: "info"/, 'an actionable plan review reminder is not presented as a destructive error');
  assert.match(
    styles,
    /\.astryx-toast:has\(\.plan-run-blocked-toast\) \{[\s\S]*--text-body-size: var\(--type-hint-size\);[\s\S]*background-color: var\(--secondary\);[\s\S]*border: 1px solid var\(--border-strong\);[\s\S]*border-radius: var\(--radius-compact-control-base\);/,
    'the review reminder is compact, neutrally outlined, and avoids the destructive toast treatment',
  );
  assert.match(
    styles,
    /\.plan-run-blocked-toast \{\s*align-items: center;\s*color: var\(--overlay-foreground\);\s*display: inline-flex;\s*gap: var\(--spacing-2\);\s*\}/,
  );
  assert.match(
    styles,
    /\.astryx-toast:has\(\.plan-run-blocked-toast\) \.astryx-button \{\s*color: var\(--overlay-foreground\);\s*\}/,
    'the dismiss control remains visible against the secondary reminder surface',
  );
});

test('the central plan pane has no Activity ledger', () => {
  const page = readCode('PlanEditorPage.tsx');
  assert.ok(!page.includes('PlanActivity'), 'Activity must not be imported or rendered in the central pane');
  assert.ok(!page.includes('localActivity'), 'session-only activity state has no consumer after the ledger is removed');
  assert.ok(!page.includes('result.activity'), 'a completed turn must not retain a summary for a removed surface');
  assert.ok(!planFiles.includes('PlanActivity.tsx'), 'the unused Activity component must not remain in the plan surface');
});

test('no write bypasses the digest guard', () => {
  // The native writer treats a null expected digest as create-only, so a blind
  // overwrite is not merely unsafe, it is rejected. Every write must prove it
  // read the bytes it intends to replace.
  for (const name of planFiles) {
    const unguarded = readCode(name).match(/replace\([^,)]+,\s*null\s*,/g) ?? [];
    assert.equal(unguarded.length, 0, `${name} writes without a digest it actually read`);
  }
});

test('stop proves the session is closed without touching the draft', () => {
  const brainstorm = readCode('usePlanBrainstorm.ts');
  // One function owns ending a turn, so no caller can invent an order of its
  // own; `stop`, a recovery retry, and a turn that would not close all use it.
  const terminate = brainstorm.slice(
    brainstorm.indexOf('const terminate = useCallback'),
    brainstorm.indexOf('const run = useCallback'),
  );
  const closed = terminate.indexOf('await handle.stop()');
  assert.ok(closed > 0, 'ending a turn must close the session');
  assert.ok(!terminate.includes('replace('), 'stopping a read-only turn must not write the draft');
  // A close that fails is not a stop, so it must hold the surface in recovery.
  assert.ok(terminate.includes('catch'), 'a failed close must be handled, not assumed');
  assert.ok(
    /kind:\s*['"]stop-failed['"]/.test(terminate),
    'a close that failed must hold in recovery',
  );

  // `stop` must not swallow a close failure. Rollback during setup may, because
  // there is no turn yet to be wrong about.
  const turn = stripComments(agentTurnSource());
  const stopPath = turn.slice(turn.indexOf('stop: async ()'));
  assert.ok(
    !stopPath.includes('.catch(() => undefined)'),
    'stop cannot claim closure it did not achieve',
  );
});

test('a turn that would not close is never reported as a normal ending', () => {
  // Settlement carries the session's fate, not only the turn's. A thrown close
  // failure is indistinguishable from any other error at a `catch`, which is how
  // it was swallowed and reported as a completed turn.
  const turn = stripComments(agentTurnSource());
  assert.match(turn, /kind:\s*['"]uncontrolled['"]/, 'a failed close must be its own termination');
  const settleStart = turn.indexOf('const settled = (async ()');
  const settle = turn.slice(settleStart, turn.indexOf('return {\n', settleStart));
  assert.ok(
    settle.indexOf('await close()') < settle.lastIndexOf('return end'),
    'the ending is only reported once the session is proven closed',
  );

  // And the hook must route that termination into stop-failed recovery, never
  // into a restore that would race an agent still holding the file.
  const brainstorm = readCode('usePlanBrainstorm.ts');
  const run = brainstorm.slice(brainstorm.indexOf('const run = useCallback'));
  const uncontrolled = run.search(/termination\.kind === ['"]uncontrolled['"]/);
  assert.ok(uncontrolled > 0, 'run must handle a session it could not close');
  assert.ok(
    run.slice(uncontrolled, uncontrolled + 400).includes('terminate('),
    'an uncontrolled turn must be terminated, not settled as if it had stopped',
  );
});

test('a session being created is owned before it exists', () => {
  // Creating a session is an await. During it the surface is already locked but
  // holds no handle, so Stop did nothing and unmount saw nothing to close - and
  // a session that arrived afterwards ran with no owner at all.
  const brainstorm = readCode('usePlanBrainstorm.ts');
  const run = brainstorm.slice(brainstorm.indexOf('const run = useCallback'));
  const claimed = run.indexOf('pendingStartRef.current = pendingStart');
  const created = run.indexOf('await startAgentTurn(');
  const admitted = run.indexOf('onAdmitted()');
  assert.ok(claimed > 0 && created > claimed, 'ownership is claimed before the session exists');
  const late = run.indexOf('pendingStart.cancelled ===');
  assert.ok(late > created && late < admitted, 'a late session is judged before it is admitted');
  assert.ok(
    run.slice(created, admitted).includes('handle.stop()'),
    'a session nobody owns any more must be closed, not admitted',
  );

  for (const giveUp of ['const stop = useCallback', 'useEffect(']) {
    const body = brainstorm.slice(brainstorm.indexOf(giveUp));
    assert.ok(
      body.slice(0, 600).includes('pendingStartRef.current'),
      `${giveUp.trim()} must give up a start that has no handle yet`,
    );
  }
});

test('an agent append reaches the live draft through the digest guard', () => {
  const brainstorm = readBrainstorm('hooks/usePlanBrainstorm.ts');
  assert.ok(
    brainstorm.includes('await replace(next, baseDigest'),
    'returned Markdown is applied only against the exact draft shown to the agent',
  );
  assert.ok(!brainstorm.includes('execReadPlan'), 'the response is authoritative; no file is re-read');
});

test('no brainstorm prompt, reply, or reasoning is persisted', () => {
  const brainstorm = readCode('usePlanBrainstorm.ts');
  for (const persist of ['planAddComment', 'planStartAIReview', 'localStorage', 'sessionStorage']) {
    assert.ok(!brainstorm.includes(persist), `brainstorm must not persist through ${persist}`);
  }
});

test('the agent turn always closes its session, and a failed close is retryable', () => {
  const turn = stripComments(agentTurnSource());
  assert.ok(turn.includes('closePlanHarnessSession'), 'the plan session must be closed');
  assert.ok(turn.includes('finally'), 'closing must survive a throw');
  // Success is remembered so settle and stop never double-close.
  assert.ok(turn.includes('closed = attempt'), 'closing must be idempotent across settle and stop');
  // Failure is not remembered: a session we failed to close is still open, and
  // the next attempt has to be allowed to succeed.
  assert.ok(
    turn.includes('if (closed === attempt) closed = null'),
    'a rejected close must not be memoised as the outcome',
  );
  // A created session with no listener is an agent nobody can stop.
  assert.ok(turn.includes('abandonSession'), 'a failed setup must close the session it created');
});

test('every timer the surface starts is cleared', () => {
  for (const name of planFiles) {
    const source = readPlanSource(name);
    const started = (source.match(/window\.setTimeout\(/g) ?? []).length;
    if (started === 0) continue;
    assert.ok(
      (source.match(/window\.clearTimeout\(/g) ?? []).length >= started,
      `${name} starts ${started} timers with fewer clears`,
    );
  }
});

test('a rewriting brainstorm reaches the proposal card', () => {
  const brainstorm = readCode('usePlanBrainstorm.ts');
  assert.ok(brainstorm.includes('proposal: { body: next'), 'the hook must return a proposal');

  // The gap this test exists for: the hook produced a proposal and the page
  // dropped it on the floor, so a rewrite was silently discarded.
  const page = readCode('PlanEditorPage.tsx');
  assert.ok(
    page.includes('result.proposal') && page.includes('presentProposal('),
    'a returned proposal must be put in front of the person, not discarded',
  );
});

test('a rewrite is proposed without writing the draft', () => {
  const brainstorm = readCode('usePlanBrainstorm.ts');
  const rewrite = brainstorm.slice(brainstorm.search(/change\.kind === ['"]rewrite['"]/));
  const offered = rewrite.indexOf('proposal: { body: next');
  const appendWrite = rewrite.indexOf('await replace(next, baseDigest');
  assert.ok(offered >= 0 && appendWrite > offered, 'rewrites return before the append-only write path');
});

test('every abnormal end of a turn leaves the draft unchanged', () => {
  // The plan policy prevents agent writes, so abnormal exits report or recover
  // without invoking the one renderer-owned draft mutation.
  const brainstorm = readBrainstorm('hooks/usePlanBrainstorm.ts');
  const run = brainstorm.slice(brainstorm.indexOf('const run = useCallback'));
  const mutation = run.indexOf('await replace(next, baseDigest');
  assert.ok(mutation > run.indexOf('termination.kind === "failed"'));
  assert.ok(mutation > run.indexOf('if (!next)'));
  assert.ok(mutation > run.indexOf('exceedsPlanBodyLimit(next)'));
  assert.ok(!run.slice(run.indexOf('} catch (error) {')).includes('replace('));
});

test('the document is not writable until its SQLite row has been read', () => {
  // Typing into a document with no digest behind it is typing that the seeding
  // read will overwrite the moment it lands.
  const doc = readCode('usePlanDocument.ts');
  // Derived from the seed the draft actually came from, never from a flag an
  // effect sets. A flag lags by a render, and that render would accept typing
  // against a newly arrived worktree using the previous snapshot's digest.
  assert.ok(
    doc.includes('writableRef.current = settled?.kind === "ready"'),
    'writability requires a digest read from the plan draft row',
  );
  assert.ok(
    doc.includes('outcome?.key === seedKey'),
    'a load result belongs to the seed it was read for, and to no other',
  );
  assert.ok(!/setPhase\(/.test(doc), 'the phase must be derived, not stored');
  const setDraft = doc.slice(doc.indexOf('const setDraft ='), doc.indexOf('const adopt ='));
  const guard = setDraft.indexOf('if (!writableRef.current) return');
  const record = setDraft.indexOf('setDraftState(next)');
  assert.ok(guard >= 0 && guard < record, 'an unwritable document must not even record the edit');

  // A failed read must not leave a blank, editable buffer behind.
  assert.ok(doc.includes('kind: "error"'), 'a failed load is a state, not a silent fallback');
  assert.ok(doc.includes('retryLoad'), 'and it must offer a way to try again');
});

test('a plan with no file yet is created before it is editable', () => {
  // Seeding the generated template as though it were already saved left a draft
  // that was clean with a null digest: the first flush wrote nothing and
  // returned nothing, so Confirm and Brainstorm both refused until the person
  // happened to type.
  const doc = readCode('usePlanDocument.ts');
  const seed = doc.slice(doc.indexOf('const local = await execReadPlan'));
  const materialise = seed.indexOf('execWritePlan(');
  const ready = seed.indexOf('kind: "ready"');
  assert.ok(materialise > 0 && ready > materialise, 'the file exists before the draft is ready');
  assert.ok(
    /execWritePlan\([^)]*,\s*null\s*\)/.test(seed),
    'and it is created through the create-only precondition, not a blind write',
  );
});

test('the plan surface offers a retry when its file cannot be read', () => {
  const page = readCode('PlanEditorPage.tsx');
  assert.ok(
    /document\.phase === ['"]error['"]/.test(page),
    'a plan whose file failed to load must not render as an empty editor',
  );
  assert.ok(page.includes('document.retryLoad()'), 'the retry must actually re-read the file');
});

test('an unknown save outcome is never treated as permission to leave', () => {
  const guard = stripComments(readFileSync(
    new URL('../ui/app/console/navigation/NavigationGuardProvider.tsx', import.meta.url),
    'utf8',
  ));
  const guardModel = readFileSync(
    new URL('../ui/app/console/navigation/model/leave-guard.ts', import.meta.url),
    'utf8',
  );
  // A guard that threw or timed out has not saved anything. Failing open here
  // discards work on the strength of a bug, so both paths must land on the same
  // explicitly unknown outcome rather than on `true`.
  const body = guard.slice(guard.indexOf('const confirmLeave ='), guard.indexOf('const value ='));
  assert.ok(body.includes('resolve(TIMED_OUT)'), 'a timeout must not resolve as consent');
  assert.ok(/catch\s*\{\s*[^}]*outcome = TIMED_OUT/.test(body), 'nor may a thrown guard');
  assert.equal(
    (body.match(/return true/g) ?? []).length,
    2,
    'only a missing guard and a genuine success may return true',
  );
  assert.ok(body.includes("'unknown' : outcome"), 'anything else must ask the person');
  // Failing closed without an escape hatch would trap the person in the window.
  assert.ok(guardModel.includes('Leave without saving'), 'the person must always have a way out');
  assert.ok(guardModel.includes('GUARD_TIMEOUT_MS'), 'and the wait must stay bounded');
});

test('a refusal says which kind of refusal it is', () => {
  // One boolean cannot tell unsaved typing apart from an agent nobody could
  // stop, and the generic discard is only an answer to the first of those.
  const guard = stripComments(readFileSync(
    new URL('../ui/components/navigation-guard/NavigationGuardContext.ts', import.meta.url),
    'utf8',
  ));
  assert.ok(guard.includes("'allow' | 'unsaved' | 'termination_unknown'"), 'the result is tagged');
  const prompt = stripComments(readFileSync(
    new URL('../ui/app/console/navigation/model/leave-guard.ts', import.meta.url),
    'utf8',
  ));
  const unknownTermination = prompt.indexOf('termination_unknown:');
  assert.ok(unknownTermination > 0, 'it must have copy of its own');
  assert.ok(
    prompt.slice(unknownTermination).includes('leave: null'),
    'leaving settles nothing here, so it must not be offered',
  );

  // The surface must classify, not collapse back to a boolean on the way out.
  const page = readCode('PlanEditorPage.tsx');
  assert.ok(
    /if \(turn !== ['"]allow['"]\) return turn/.test(page),
    'the turn own reason must reach the shell unchanged',
  );
});

test('recovery is document state, not composer state', () => {
  // Hiding recovery behind Comment left a locked plan showing a Stop button
  // that did nothing, with the actions that would unlock it off screen.
  const page = readCode('PlanEditorPage.tsx');
  assert.ok(
    /recovery=\{controller\.brainstorm\.recovery\}/.test(page),
    'recovery must render whatever mode the composer is in',
  );
  const composer = readCode('PlanComposer.tsx');
  assert.ok(
    composer.includes('const canChangeMode = !recovery'),
    'and the mode cannot be changed out from under an unresolved recovery',
  );
});

test('the shell has exactly one route mutator, and it is guarded', () => {
  const shell = stripComments(navigationSource);
  // The raw setter is deliberately named so no call site changes the route
  // casually; every person-triggered transition goes through the gate first.
  assert.ok(!/[^a-zA-Z]setRoute\(/.test(shell), 'setRoute must not be callable directly');
  assert.ok(shell.includes('setRouteDirect'), 'the raw setter is explicitly named');

  // The sidebar is reachable from every surface, so a task click is the most
  // likely way to unmount a plan mid-edit.
  assert.ok(
    taskRuntimeSource.includes('navigation.withLeaveGuard(() => openTaskConversationNow(conversationId));'),
    'opening a task must ask the open surface first',
  );
});

test('the comment action is offered only when a comment can actually be recorded', () => {
  // A comment anchors to the confirmed revision, and the API rejects any other
  // anchor. Enabling Send on an unconfirmed plan produced a live-looking
  // button whose click was dropped by a silent guard, with no message anywhere.
  const page = readCode('PlanEditorPage.tsx');
  assert.ok(
    /const canComment =[^;]*confirmedPlanRevisionId/.test(page),
    'comment readiness must include the confirmed revision the server requires',
  );
  assert.ok(
    /controller\.mode === ['"]comment['"] \? controller\.canComment : controller\.canBrainstorm/.test(page),
    'the submit gate must use that readiness rather than organizationId alone',
  );
  assert.ok(
    /['"]Confirm this plan before commenting['"]/.test(page),
    'the refusal must name the action that unlocks it',
  );

  // Defense in depth: the hook that owns the call must never refuse in silence.
  const hook = readCode('usePlanComments.ts');
  assert.ok(
    /reportError\([^)]*Confirm this plan before adding comments/.test(hook),
    'a refused comment must reach the status slot',
  );
});

test('the plan header locates the plan rather than retitling it', () => {
  const header = readCode('PlanHeader.tsx');
  assert.ok(!header.includes('planStatusMeta'), 'status lives in the rail, not twice on screen');
  assert.ok(!header.includes('PlanStatusGlyph'), 'the header must not carry a redundant leading glyph');
  // Everything is one vertically-centred row: identity, formatting while
  // writing, then status and actions. The bar carries its own bottom divider,
  // the way every document toolbar in the app does, now that it is the only
  // chrome above the page.
  assert.match(header, /<header className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-4">/,
    'the plan is one centred command line, not a stack of bands');

  // The document's own `# ` line is the title. Printing it again directly
  // above itself gave every plan two titles, and the chrome copy became a lie
  // the moment someone edited the real one.
  assert.ok(!header.includes('plan.title'), 'the document owns the title; the header must not repeat it');
  // Identity is the short key alone, the way Linear or Jira shows an issue. The
  // repository is already named in the tab strip and the sidebar, so it is not
  // repeated here.
  assert.ok(!header.includes('plan.repositoryName'), 'the header shows the key, not the repository path');
  assert.match(header, /<span className="type-mono text-foreground">\{planKey\}<\/span>/,
    'the plan key is the header identity, in monospace like an issue key');

  // Formatting acts on the editor, so it rides the same line only while
  // writing, composed from the shared control rather than a second copy.
  assert.match(header, /isWriting && \(/, 'formatting joins the row only while writing');
  assert.match(header, /<MarkdownFormatControls canvas=\{canvas\} readOnly=\{formattingDisabled\} \/>/,
    'the header reuses the shared formatting controls, not its own copy');

  // The status can never push a button off the row.
  assert.match(header, /flex min-w-0 items-center gap-1\.5 type-micro/,
    'the status truncates within its own min-w-0 box');
  assert.match(header, /<div className="flex shrink-0 items-center gap-1">/,
    'the action cluster never shrinks');

  // Confirm is an occasional, considered decision, so it reads as a named
  // action. It stays quiet because Run is the one primary action here.
  const confirmIndex = header.indexOf('<span>Confirm</span>');
  const runIndex = header.indexOf('aria-label="Run plan"');
  assert.ok(confirmIndex >= 0, 'Confirm is a named action, not a glyph to hover and guess at');
  assert.ok(runIndex > confirmIndex, 'Confirm precedes Run in the action cluster');
  // Scoped to the Confirm button itself: Run's primary surface is declared a
  // few lines later, and a loose window would read it as Confirm's.
  const confirmButton = header.slice(header.indexOf('onClick={onConfirm}'), confirmIndex);
  assert.ok(!confirmButton.includes('bg-primary'), 'only Run may carry the primary surface');
  assert.ok(!confirmButton.includes('bg-accent'), 'Confirm reads as a quiet text action, not a filled control');
  assert.match(header, /aria-label="Run plan"[\s\S]{0,240}rounded-compact-control bg-primary/);

  // The old AI Review glyph only scrolled the rail into view; the rail already
  // carries its own count, so a permanent header slot bought nothing.
  assert.ok(!header.includes('AiReviewGlyph'), 'review is submitted from its one home in the rail');
  assert.ok(!header.includes('onOpenReviews'), 'no header control may point at a group that shows its own count');
});

test('human approval is gone from the plan surface entirely', () => {
  // A plan is reviewed by talking about it and resolving what was raised. Two
  // answers to "has this been reviewed" is how the unused one rots.
  for (const name of planFiles) {
    const source = readCode(name);
    for (const forbidden of ['Approve', 'requireHumanApproval', 'approvedPlanRevisionId', 'addReviewer', 'submitReview']) {
      assert.ok(!source.includes(forbidden), `${name} still carries ${forbidden}`);
    }
  }
  const rendererSource = readdirSync(new URL('../ui/', import.meta.url), { recursive: true })
    .filter((path): path is string => typeof path === 'string' && /\.tsx?$/.test(path))
    .map((path) => readFileSync(new URL(path, new URL('../ui/', import.meta.url)), 'utf8'))
    .join('\n');
  for (const retired of ['plan_mutate_reviewer', 'plan_submit_review', 'plan_update_settings']) {
    assert.ok(!rendererSource.includes(retired), `${retired} must not be callable from the renderer`);
  }
});

test('a comment thread is one level deep everywhere it is expressed', () => {
  const card = readCommentCard();
  // The card renders replies from one array and offers Reply only on the root.
  assert.ok(card.includes('replies.map('), 'replies render as one flat list');
  assert.ok(!/reply\.replies|thread\.replies\[\d+\]\.replies/.test(card), 'no nested reply rendering');
  const hook = readCode('usePlanComments.ts');
  assert.ok(
    /reply: \(parentCommentId, body\) => write\(parentCommentId, "", "", body\)/.test(hook),
    'a reply carries no anchor: the root owns where the thread points',
  );
});

test('the comment column offers exactly the four thread actions', () => {
  const card = readCommentCard();
  assert.ok(card.includes('Show in plan'), 'jump to the anchored text');
  assert.ok(card.includes('Resolve thread') && card.includes('Reopen thread'), 'resolve and reopen');
  assert.ok(card.includes('Send to agent'), 'hand the thread to an agent');
  assert.ok(card.includes('label="Reply"'), 'reply');
  assert.ok(!card.includes('Copy link'), 'no link affordance was asked for and none exists');

  const column = readCode('PlanComments.tsx');
  assert.match(column, /label: "Open".*label: "Resolved".*label: "All"/s);
  assert.ok(!column.includes('Outdated'), 'the filter is Open / Resolved / All');
});

test('a comment card has exactly one content edge, and it is the card padding', () => {
  const card = readCommentCard();
  // Indenting the body to clear the disclosure arrow spent 22px of a 300px rail
  // on an empty column and shortened every line of every comment to pay for it.
  assert.ok(!card.includes('CONTENT_INDENT'), 'no reserved gutter down the left of the card');
  assert.ok(!/pl-5.5|pl-\[22px\]/.test(card), 'the body starts on the card padding, not under the avatar');
  assert.ok(card.includes('grid size-3.5 shrink-0 place-items-center'), 'the arrow keeps its own fixed size');
  assert.ok(!card.includes('-ml-1 grid h-6 w-5'), 'and does not hang outside the card padding');
});

test('quoted plan text is drawn as a quote, not as a second dim title', () => {
  const card = readCommentCard();
  assert.ok(card.includes('border-l-2 border-border-strong py-px pl-2 type-micro text-muted-foreground'));
  assert.ok(card.includes('title={quote}'), 'the full quote stays reachable when it truncates');
  assert.ok(card.indexOf('{quote}') < card.indexOf('<PlanCommentBody body={body} />'), 'context precedes what was said');
});

test('a resolved thread is recessed, never dimmed', () => {
  const card = readCommentCard();
  // Fading a whole card makes a settled record look like a disabled control and
  // drops its text below contrast. The surface changes; the text does not.
  assert.ok(!card.includes('opacity-80'), 'a resolved card must not fade its own text');
  assert.ok(card.includes('border-border/40 bg-muted/20 hover:border-border'));
  assert.ok(card.includes('text-success'), 'resolution is stated by a mark in the header');
  assert.ok(
    card.includes('<span className="sr-only">Resolved by {displayNameOf(root.resolvedByUserId)}</span>'),
    'and who resolved it is still announced, without spending a row on it',
  );
  assert.ok(!/<p[^>]*>\s*Resolved by /.test(card), 'the standalone resolved line is gone');
});

test('thread actions are revealed by hover or focus and stay reachable by keyboard', () => {
  const card = readCommentCard();
  assert.ok(card.includes('group/comment'), 'the card is the hover group');
  assert.ok(card.includes('opacity-0 transition-opacity duration-(--duration-fast) group-hover/comment:opacity-100 group-focus-within/comment:opacity-100'));
  // `hidden` would remove the buttons from the tab order entirely, so a person
  // who never touches a pointer could not resolve a thread at all.
  assert.ok(!/group-hover\/comment:flex/.test(card), 'the actions must not be display:none until hover');
  assert.ok(card.includes('IconAction'), 'jump and resolve stay icon actions');
});

test('one disclosure arrow turns, and the reply count only shows while folded', () => {
  const card = readCommentCard();
  assert.ok(card.includes('rotate-90'), 'the arrow rotates');
  assert.ok(!card.includes('ChevronDownGlyph'), 'two glyphs no longer swap on toggle');
  assert.ok(card.includes('{!controller.expanded && replies.length > 0 &&'), 'the count gives way to the replies themselves');
  assert.ok(card.includes('TaskConversationGlyph'));
});

test('the reply composer is recessed, says how to send, and has one primary action', () => {
  const composer = readComment('components/PlanCommentReplyComposer.tsx');
  assert.ok(composer.includes('bg-background'), 'the field is recessed against the card it sits in');
  assert.ok(!composer.includes('bg-card'), 'a field the same colour as its card is invisible');
  assert.ok(composer.includes('Return to send'));
  assert.equal((composer.match(/(?:^|\s)bg-primary(?=\s)/g) ?? []).length, 1, 'exactly one primary action');
  assert.ok(composer.includes('disabled:bg-muted disabled:text-muted-foreground'));
  assert.ok(!composer.includes('active:scale-95'), 'a 24px rail button does not need a press animation');
});

test('sending a thread to an agent goes through the composer the person can edit', () => {
  const page = readCode('PlanEditorPage.tsx');
  const handoff = page.slice(page.indexOf('const sendThreadToAgent'));
  assert.ok(handoff.includes('threadAsPrompt(thread, comments.displayNameOf)'), 'the prompt is the thread, verbatim');
  assert.ok(/changeMode\(['"]brainstorm['"]\)/.test(handoff), 'and it lands in the agent composer');
  assert.ok(
    /current\.trim\(\) \?/.test(handoff),
    'text the person already typed is kept, never replaced by the thread',
  );
  assert.ok(
    !/sendThreadToAgent[\s\S]{0,400}brainstorm\.run\(/.test(page),
    'no hidden second turn path: the person presses Send',
  );
  const card = readCommentCard();
  assert.ok(
    !card.includes('resolved') || !/onSendToAgent[\s\S]{0,200}setState/.test(card),
    'an agent turn must never resolve a thread on a person behalf',
  );
});

test('the final comment card keeps interaction state and views', () => {
  const root = readComment('PlanCommentCard.tsx');
  const controller = readComment('hooks/usePlanCommentCardController.ts');
  const actions = readComment('components/PlanCommentActions.tsx');
  const composer = readComment('components/PlanCommentReplyComposer.tsx');

  for (const source of [root, controller, actions, composer]) {
    assert.ok(source.split('\n').length < 200);
  }
  assert.match(controller, /if \(isResolved\) setExpanded\(false\)/);
  assert.match(controller, /setReplying\(false\);\s*onReply\(body\)/);
  assert.match(root, /<PlanCommentReplyComposer/);
  assert.match(root, /onClick=\{onSendToAgent\}/);
});

test('the notes projection follows server truth and never blocks the person', () => {
  const hook = readCode('usePlanComments.ts');
  assert.ok(hook.includes('buildPlanNotes(detail.plan.title, detail.comments'), 'projected from the detail, not from a mutation result');
  assert.ok(hook.includes('execWritePlanNotes('), 'and written through the one native writer');
  assert.ok(hook.includes('createProjectionWriter('), 'writes are serialized: two in flight can land out of order');
  assert.ok(
    !readCode('usePlanDocument.ts').includes('Notes'),
    'plan.md keeps its single writer; notes are a separate file',
  );
});

test('the committed projection is the same file for every reader', () => {
  // notes.md is read by a teammate in git and by an agent in a worktree. A name
  // that depends on who is looking would make identical data produce different
  // bytes, and an email address in a repository is personal data nobody agreed
  // to publish.
  const hook = readCode('usePlanComments.ts');
  const projection = hook.slice(hook.indexOf('const projectionNameOf'), hook.indexOf('const threads'));
  assert.ok(!projection.includes('"You"'), 'no viewer-relative name may reach the file');
  assert.ok(!projection.includes('.email'), 'no email address may reach the file');
  assert.ok(
    /display_name \|\| null/.test(projection) && !/\|\|\s*userId/.test(projection),
    'a display name or nothing: a user id fallback would commit account data',
  );
  assert.ok(
    /buildPlanNotes\([\s\S]{0,200}projectionNameOf/.test(hook),
    'the file must be built with the stable resolver, not the on-screen one',
  );
  assert.ok(
    /displayNameOf[\s\S]{0,200}"You"/.test(hook),
    'the on-screen resolver still says You, which is what a person should read',
  );
  const notes = [
    readEditor('model/plan-notes.ts'),
    readEditor('model/current-review-findings.ts'),
    readEditor('model/plan-notes-format.ts'),
  ].join('\n');
  assert.ok(!notes.includes('localeCompare'), 'no locale-sensitive comparison in a committed file');
  assert.ok(
    !readComment('model/plan-comments.ts').includes('localeCompare'),
    'nor in the ordering it depends on',
  );
});

test('Plan note projection has one final owner', () => {
  const finalNotes = [
    readEditor('model/plan-notes.ts'),
    readEditor('model/current-review-findings.ts'),
    readEditor('model/plan-notes-format.ts'),
  ];
  const finalComments = readComment('model/plan-comments.ts');
  const updateFocus = readEditor('runtime/draft-plan-updates-focus.ts');

  for (const source of [...finalNotes, finalComments]) {
    assert.ok(source.split('\n').length < 200);
    assert.ok(!source.includes('console/'));
  }
  assert.match(updateFocus, /from '..\/model\/plan-notes\.js'/);
});

test('the loading skeleton is the arriving layout, not a spinner', () => {
  const page = readCode('PlanEditorPage.tsx');
  const skeleton = readCode('PlanSkeleton.tsx');
  assert.ok(!page.includes('Spinner'), 'a centred spinner tells the person nothing about what is arriving');
  assert.ok(page.includes('<PlanSkeleton />'));

  // The whole value of a skeleton is that nothing moves when content lands, so
  // it must be built from the same measurements as the real surface.
  const document_ = readCode('PlanDocument.tsx');
  const header = readCode('PlanHeader.tsx');
  assert.match(page, /<main className="flex h-full min-h-0 flex-col">/);
  assert.match(skeleton, /<main className="flex h-full min-h-0 flex-col motion-safe:animate-pulse">/);
  assert.doesNotMatch(skeleton, /<aside/, 'the workspace owns the stable inspector column');
  assert.match(header, /h-11 shrink-0/);
  assert.match(skeleton, /h-11 shrink-0/, 'the command bar must not change height when it fills');
  // A plan opens rendered on one command line, so the arriving layout is that
  // line and then the document. There is no separate formatting strip to draw,
  // so the document composes no DocumentToolbar and the skeleton reserves no
  // band beneath the bar.
  assert.ok(!document_.includes('<DocumentToolbar'), 'the plan document draws no strip of its own');
  assert.ok(!/h-9 shrink-0 items-center border-b/.test(skeleton),
    'a strip the plan does not open with must not be reserved in the skeleton');
  const canvasMetrics = readFileSync(
    new URL('../ui/features/workspace/documents/canvas/theme/metrics.ts', import.meta.url),
    'utf8',
  );
  assert.match(canvasMetrics, /export const BLOCK_LANE_WIDTH = 960/);
  assert.match(skeleton, /maxWidth: 960/, 'the document lane is the same width in both');
  assert.match(skeleton, /max-w-\[680px\]/, 'placeholder text sits on the real prose measure');
  assert.match(document_, /const TOP_INSET = 16/);
  assert.match(skeleton, /pt-4/, 'the same 16px top inset, so the title does not shift');

  // Reduced motion gets a calm static layout, not a throbbing one.
  for (const pulse of skeleton.match(/animate-pulse/g) ?? []) assert.equal(pulse, 'animate-pulse');
  assert.ok(!/(?<!motion-safe:)animate-pulse/.test(skeleton), 'the pulse must be motion-safe only');
  assert.ok(skeleton.includes('role="status"'), 'one polite announcement for the whole surface');
  assert.equal((skeleton.match(/aria-hidden="true"/g) ?? []).length, 1,
    'the workspace document lane is hidden behind that one message');
});
