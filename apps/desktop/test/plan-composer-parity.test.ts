import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');
const workspaceComposer = read('../ui/features/conversations/composer/components/HarnessComposer.tsx');
const workspaceComposerController = read('../ui/features/conversations/composer/hooks/useHarnessComposerController.ts');
const workspaceComposerPresentation = read('../ui/features/conversations/composer/hooks/useComposerPresentationState.ts');
const workspaceSelectorRow = read('../ui/features/conversations/composer/components/ComposerSelectorRow.tsx');
const workspaceComposerTarget = read('../ui/features/conversations/composer/hooks/useComposerTarget.ts');
const planComposer = read('../ui/features/goals/editor/composer/PlanComposer.tsx');
const planComposerSelectorRow = read('../ui/features/goals/editor/composer/components/PlanComposerSelectorRow.tsx');
const planComposerInput = read('../ui/features/goals/editor/composer/components/PlanComposerInput.tsx');
const planComposerPresentation = read('../ui/features/goals/editor/composer/model/presentation.ts');
const planDocument = read('../ui/features/goals/editor/components/PlanDocument.tsx');
const planPage = read('../ui/features/goals/editor/components/PlanEditorCanvas.tsx');
const conversationComposition = read('../ui/app/console/composition/runtime/useConsoleConversationCore.ts');
const picker = read('../ui/features/conversations/composer/components/HarnessModelPicker.tsx');
const pickerMenus = read('../ui/features/conversations/composer/components/HarnessModelPickerMenus.tsx');
const planAgent = read('../ui/features/goals/editor/hooks/usePlanAgentCatalog.ts');
const planTurn = [
  read('../ui/features/conversations/transcript/runtime/plan-turn-scope.ts'),
  read('../ui/features/conversations/transcript/runtime/agent-turn.ts'),
  read('../ui/features/conversations/transcript/runtime/agent-turn-stream.ts'),
].join('\n');
const modeToggle = read('../ui/components/ModeToggle.tsx');
const workspaceComposerDestination = read('../ui/features/conversations/composer/workspace/useWorkspaceComposerDestination.ts');
const composerRuntime = read('../ui/features/conversations/composer/hooks/useComposerRuntime.ts');

test('workspace and plan prompts share expansion and agent-model selection', () => {
  assert.match(workspaceComposer, /useHarnessComposerController/);
  assert.match(workspaceComposerController, /useComposerPresentationState/);
  assert.match(workspaceComposerPresentation, /useExpandableComposer/);
  assert.match(planComposer, /useExpandableComposer/);
  assert.match(workspaceSelectorRow, /<HarnessModelPicker/);
  assert.match(planComposerSelectorRow, /HarnessModelPicker/);
  assert.doesNotMatch(planComposer, /PlanSelect/);
});

test('the final composer owns bounded behavior', () => {
  assert.ok(planComposer.split('\n').length < 200);
  assert.ok(planComposer.indexOf('<PlanComposerSelectorRow') < planComposer.indexOf('<PlanComposerInput'));
  assert.match(planComposer, /useTauriFileDrop/);
  assert.match(planComposer, /forceExpanded: isAgentWorking \|\| !!recovery/);
});

test('plan composer modes are a compact icon-only pill', () => {
  assert.match(planComposerSelectorRow, /aria(?:L|-l)abel="Plan action"/);
  assert.match(planComposer + modeToggle, /rounded-pill/);
  assert.match(planComposerPresentation, /label: 'Comment'/);
  assert.match(planComposerPresentation, /label: 'Plan with AI'/);
  assert.match(modeToggle, /content=\{item\.label\}/);
  assert.match(modeToggle, /translate-x-full/);
});

test('plan composer modes use distinct glyphs', () => {
  const icons = [
    read('../ui/components/icons/catalog/documents.ts'),
    read('../ui/components/icons/catalog/navigation.ts'),
  ].join('\n');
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
  assert.match(conversationComposition, /useComposerRuntime/);
  assert.match(composerRuntime, /useWorkspaceComposerDestination/);
  assert.match(workspaceComposerDestination, /useComposerClearance/);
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
  assert.match(planComposerSelectorRow, /items=\{MODES\.map/);
  assert.match(modeToggle, /value === item\.value/);
  assert.match(modeToggle, /aria-hidden="true"/);
});

test('selected plan text stays between the action selector and prompt input', () => {
  const actionSelector = planComposerSelectorRow.search(/aria(?:L|-l)abel="Plan action"/);
  const selectedText = planComposerInput.indexOf('{anchor &&');
  const promptInput = planComposerInput.indexOf('<textarea');
  assert.ok(actionSelector >= 0 && selectedText >= 0 && promptInput > selectedText,
    'the action selector must render before selected text, which remains above the prompt input');
  assert.ok(planComposer.indexOf('<PlanComposerSelectorRow') < planComposer.indexOf('<PlanComposerInput'));
});

test('selected plan text has no interior divider above or below it', () => {
  const selectedTextStart = planComposerInput.indexOf('{anchor &&');
  const promptInputStart = planComposerInput.indexOf('<textarea');
  const selectedText = planComposerInput.slice(selectedTextStart, promptInputStart);
  assert.doesNotMatch(planComposerSelectorRow, /\bborder-b\b/, 'the selector must not create an upper divider for selected text');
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
  assert.match(pickerMenus, /Retry models/);
  assert.match(pickerMenus, /onRetryModels/);
});

test('plan model catalogs follow the workspace per-harness cache lifecycle', () => {
  assert.match(planAgent, /modelsByHarness/);
  assert.match(planAgent, /modelLoadFailedFor/);
  assert.match(planAgent, /retryModels/);
  assert.match(planAgent, /getPlanHarnessModels\(binding\.planId, binding\.repositoryId, harnessId\)/);
});

test('selecting AI uses the registered repository without preparing a checkout', () => {
  assert.match(planComposerSelectorRow, /agentSelectionAvailable/);
  assert.match(planPage, /agentSelectionAvailable=\{!!controller\.binding\}/);
  assert.match(planPage, /onModeChange=\{controller\.changeMode\}/);
  assert.doesNotMatch(planPage, /usePlanScopePreparation/);
  assert.doesNotMatch(conversationComposition, /startPreparePlanScope|preparePlanScope/);
  assert.match(planTurn, /repositoryId/);
});

test('prompt input box uses Settings as source of truth and offers all enabled agents without secondary filtering', () => {
  assert.doesNotMatch(workspaceComposerTarget, /PLAN_HARNESS_IDS/);
  assert.match(workspaceComposerTarget, /useReadyHarnesses\(\)/);
  assert.match(workspaceComposerController, /inventory: target\.inventory,/);
});

test('plan AI uses ephemeral plan sessions instead of durable coding conversations', () => {
  assert.match(planTurn, /platform\/tauri\/harness\/plans\.js/);
  assert.match(planTurn, /platform\/tauri\/harness\/events\.js/);
  assert.doesNotMatch(planTurn, /shared\/ipc\.js/);
  assert.match(planTurn, /createPlanHarnessSession\(/);
  assert.match(planTurn, /sendPlanHarnessText\(/);
  assert.match(planTurn, /closePlanHarnessSession\(/);
  assert.doesNotMatch(planTurn, /createHarnessSession\(/);
  assert.doesNotMatch(planTurn, /sendHarnessText\(/);
  assert.doesNotMatch(planTurn, /closeHarnessSession\(/);
});
