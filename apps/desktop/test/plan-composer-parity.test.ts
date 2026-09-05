import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');
const workspaceComposer = read('../ui/console/HarnessComposer.tsx');
const planComposer = read('../ui/console/cadence/plan/PlanComposer.tsx');
const planDocument = read('../ui/console/cadence/plan/PlanDocument.tsx');
const planPage = read('../ui/console/cadence/plan/PlanEditorPage.tsx');
const cadenceSurface = read('../ui/console/cadence/CadenceSurface.tsx');
const main = read('../ui/console/main.tsx');
const picker = read('../ui/console/HarnessModelPicker.tsx');
const planAgent = read('../ui/console/cadence/plan/usePlanAgent.ts');
const planTurn = read('../ui/console/agent-turn.ts');

test('workspace and plan prompts share expansion and agent-model selection', () => {
  assert.match(workspaceComposer, /useExpandableComposer/);
  assert.match(planComposer, /useExpandableComposer/);
  assert.match(workspaceComposer, /HarnessModelPicker/);
  assert.match(planComposer, /HarnessModelPicker/);
  assert.doesNotMatch(planComposer, /PlanSelect/);
});

test('plan composer modes are a compact icon-only pill', () => {
  assert.match(planComposer, /aria-label="Plan action"/);
  assert.match(planComposer, /rounded-pill/);
  assert.match(planComposer, /label: 'Comment'/);
  assert.match(planComposer, /label: 'Plan with AI'/);
  assert.match(planComposer, /<Tooltip key=\{entry\.mode\} content=\{entry\.label\}/);
  assert.doesNotMatch(planComposer, /\{entry\.label\}<\/span>/);
  assert.match(planComposer, /translate-x-full/);
  assert.match(planComposer, /bg-primary\/15/);
  assert.match(planComposer, /text-agent/);
  assert.doesNotMatch(planComposer, /bg-agent text-foreground dark:text-primary-foreground shadow-control/);
});

test('plan composer modes use distinct glyphs', () => {
  const icons = read('../ui/shared/icons.ts');
  const comment = /export const CommentModeGlyph: IconType = (\w+);/.exec(icons)?.[1];
  const brainstorm = /export const BrainstormModeGlyph: IconType = (\w+);/.exec(icons)?.[1];
  assert.ok(comment && brainstorm);
  assert.notEqual(comment, brainstorm);
  assert.notEqual(brainstorm, /export const SkillsGlyph: IconType = (\w+);/.exec(icons)?.[1]);
});

test('plan formatting chrome is removed', () => {
  assert.doesNotMatch(planDocument, /PlanToolbar/);
  assert.doesNotMatch(planPage, /PlanToolbar|ToolbarAction|onToolbarAction/);
});

test('workspace and plan share measured composer clearance', () => {
  assert.match(main, /useComposerClearance/);
  assert.match(planDocument, /useComposerClearance/);
  assert.match(planDocument, /surfaceBottomInset\(composerClearance\.height \+ composerClearance\.gap\)/);
  // Applied as an inline style, whatever the formatting of the object literal.
  assert.match(planDocument, /style=\{\{[\s\S]{0,40}paddingBottom:/);
});

test('the plan composer is attached to the pane bottom with workspace dock geometry', () => {
  assert.match(planDocument, /absolute inset-x-0 bottom-0 z-20[^\n]+px-4 sm:px-6/);
  assert.match(planDocument, /pointer-events-auto[^\n]+max-w-\[900px\]/);
  assert.doesNotMatch(planDocument, /bottom-0[^\n]+pb-4/);
  assert.match(planComposer, /rounded-t-dock border border-b-0/);
});

test('the plan action control differentiates neutral and agent selections', () => {
  assert.match(planComposer, /mode === entry\.mode/);
  // Neutral and agent halves carry the same weight; the neutral thumb cannot be
  // card-coloured, because the composer it sits on is card-coloured.
  assert.match(planComposer, /mode === 'brainstorm' \? 'bg-primary\/15' : 'bg-accent'/);
  assert.match(planComposer, /mode === 'brainstorm' && entry\.mode === 'brainstorm'/);
  assert.match(planComposer, /aria-hidden="true"/);
});

test('selected plan text stays between the action selector and prompt input', () => {
  const actionSelector = planComposer.indexOf('aria-label="Plan action"');
  const selectedText = planComposer.indexOf('{anchor &&');
  const promptInput = planComposer.indexOf('<textarea');
  assert.ok(actionSelector >= 0 && selectedText > actionSelector && promptInput > selectedText,
    'the action and agent selector must remain above selected text, which remains above the prompt input');
});

test('selected plan text has no interior divider above or below it', () => {
  const selectorStart = planComposer.indexOf('<div ref={selectorRef}');
  const selectedTextStart = planComposer.indexOf('{anchor &&');
  const promptInputStart = planComposer.indexOf('<textarea');
  const selector = planComposer.slice(selectorStart, selectedTextStart);
  const selectedText = planComposer.slice(selectedTextStart, promptInputStart);
  assert.doesNotMatch(selector, /\bborder-b\b/, 'the selector must not create an upper divider for selected text');
  assert.doesNotMatch(selectedText, /\bborder-b\b/, 'selected text must not create a lower divider before the input');
});

test('plan header controls do not move between native pointerdown and click', () => {
  assert.doesNotMatch(planComposer, /onPointerDownCapture=\{expand\}/);
  assert.match(planComposer, /onFocusCapture=\{expand\}/);
});

test('selectable harnesses keep a non-blocking model control through catalog transitions', () => {
  assert.match(picker, /const modelSelectionAvailable =/);
  assert.match(picker, /modelSelectionAvailable &&/);
  assert.doesNotMatch(picker, /&& \(modelsLoading \|\| models\.length > 0\)/);
  assert.doesNotMatch(picker, /disabled=\{modelsLoading/);
  assert.match(picker, /Retry models/);
  assert.match(picker, /onRetryModels/);
});

test('plan model catalogs follow the workspace per-harness cache lifecycle', () => {
  assert.match(planAgent, /modelsByHarness/);
  assert.match(planAgent, /modelLoadFailedFor/);
  assert.match(planAgent, /retryModels/);
  assert.match(planAgent, /getPlanHarnessModels\(binding\.planId, binding\.repositoryId, harnessId\)/);
});

test('selecting AI uses the registered repository without preparing a checkout', () => {
  assert.match(planComposer, /agentSelectionAvailable/);
  assert.match(planPage, /agentSelectionAvailable=\{!!binding\}/);
  assert.match(planPage, /onModeChange=\{changeMode\}/);
  assert.doesNotMatch(planPage, /usePlanScopePreparation/);
  assert.doesNotMatch(cadenceSurface, /onPreparePlanScope/);
  assert.doesNotMatch(main, /startPreparePlanScope|preparePlanScope/);
  assert.match(planTurn, /repositoryId/);
});

test('home Plan mode offers only agents supported by the plan-session boundary', () => {
  assert.match(workspaceComposer, /PLAN_HARNESS_IDS = new Set\(\['claude_code', 'codex'\]\)/);
  assert.match(workspaceComposer, /captureMode && homeWorkMode === 'plan'/);
  assert.match(workspaceComposer, /inventory=\{selectableInventory\}/);
});

test('plan AI uses ephemeral plan sessions instead of durable coding conversations', () => {
  assert.match(planTurn, /createPlanHarnessSession\(/);
  assert.match(planTurn, /sendPlanHarnessText\(/);
  assert.match(planTurn, /closePlanHarnessSession\(/);
  assert.doesNotMatch(planTurn, /createHarnessSession\(/);
  assert.doesNotMatch(planTurn, /sendHarnessText\(/);
  assert.doesNotMatch(planTurn, /closeHarnessSession\(/);
});
