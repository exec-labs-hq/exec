import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const composerSource = readFileSync(
  new URL("../ui/features/conversations/composer/components/HarnessComposer.tsx", import.meta.url),
  "utf8",
);
const targetSource = readFileSync(
  new URL("../ui/features/conversations/composer/hooks/useComposerTarget.ts", import.meta.url),
  "utf8",
);
const draftStateSource = readFileSync(
  new URL("../ui/features/conversations/composer/hooks/useComposerDraftState.ts", import.meta.url),
  "utf8",
);
const selectorRowSource = readFileSync(
  new URL("../ui/features/conversations/composer/components/ComposerSelectorRow.tsx", import.meta.url),
  "utf8",
);
const submissionSource = readFileSync(
  new URL("../ui/features/conversations/composer/hooks/useComposerSubmission.ts", import.meta.url),
  "utf8",
);
const inputSource = readFileSync(
  new URL("../ui/features/conversations/composer/components/ComposerInput.tsx", import.meta.url),
  "utf8",
);
const contractsSource = readFileSync(
  new URL("../ui/features/conversations/composer/model/contracts.ts", import.meta.url),
  "utf8",
);
const controllerSource = readFileSync(
  new URL("../ui/features/conversations/composer/hooks/useHarnessComposerController.ts", import.meta.url),
  "utf8",
);
const presentationSource = readFileSync(
  new URL("../ui/features/conversations/composer/hooks/useComposerPresentationState.ts", import.meta.url),
  "utf8",
);
const stylesSource = readFileSync(
  new URL("../ui/styles/index.css", import.meta.url),
  "utf8",
);
const rootStateSource = readFileSync(
  new URL("../ui/app/console/composition/runtime/useConsoleRootState.ts", import.meta.url),
  "utf8",
);
const homeRegionSource = readFileSync(new URL('../ui/app/console/composition/ConsoleHomeRegion.tsx', import.meta.url), 'utf8');
const shellRegionSource = readFileSync(new URL('../ui/app/console/composition/ConsoleShellRegion.tsx', import.meta.url), 'utf8');
const taskComposerSource = readFileSync(
  new URL("../ui/features/tasks/components/TaskComposer.tsx", import.meta.url),
  "utf8",
);
const homeComposerSource = readFileSync(
  new URL("../ui/features/home/components/HomeComposer.tsx", import.meta.url),
  "utf8",
);
const homeEntryFlowSource = readFileSync(
  new URL("../ui/features/home/hooks/useHomeEntryFlow.ts", import.meta.url),
  "utf8",
);
const homeDraftSource = readFileSync(
  new URL("../ui/features/home/hooks/useHomeDraft.ts", import.meta.url),
  "utf8",
);
const composerRuntimeSource = readFileSync(
  new URL("../ui/features/conversations/composer/hooks/useComposerRuntime.ts", import.meta.url),
  "utf8",
);
const navigationSource = readFileSync(
  new URL("../ui/app/console/navigation/useConsoleNavigation.ts", import.meta.url),
  "utf8",
);
const projectFlowOverlaysSource = readFileSync(
  new URL("../ui/features/projects/components/ProjectFlowOverlays.tsx", import.meta.url),
  "utf8",
);
const repositoryFlowSource = readFileSync(
  new URL("../ui/features/projects/hooks/useRepositoryFlow.ts", import.meta.url),
  "utf8",
);
const expandableSource = readFileSync(
  new URL('../ui/features/conversations/composer/hooks/useExpandableComposer.ts', import.meta.url),
  'utf8',
);
const pickerSource = readFileSync(
  new URL('../ui/features/conversations/composer/components/HarnessModelPicker.tsx', import.meta.url),
  'utf8',
);
const pickerMenusSource = readFileSync(
  new URL('../ui/features/conversations/composer/components/HarnessModelPickerMenus.tsx', import.meta.url),
  'utf8',
);

test("the expanded composer grows with its draft instead of reserving a fixed viewport-height box", () => {
  assert.match(controllerSource, /useComposerPresentationState/);
  assert.match(presentationSource, /useExpandableComposer/);
  assert.match(expandableSource, /useLayoutEffect\(\(\) => \{/);
  assert.match(expandableSource, /const minimum = controlsExpanded \? EXPANDED_TEXTAREA_MIN_HEIGHT : COLLAPSED_TEXTAREA_HEIGHT;/);
  assert.match(expandableSource, /input\.style\.height = '0px';/);
  assert.match(expandableSource, /Math\.min\(input\.scrollHeight, maximum\)/);
  assert.match(expandableSource, /input\.style\.overflowY = input\.scrollHeight > maximum \? 'auto' : 'hidden';/);
  assert.match(inputSource, /controlsExpanded \? 'pl-0 pr-12' : 'px-0'/);
  assert.doesNotMatch(composerSource, /EXPANDED_INPUT_HEIGHT/);
});

test("the light homepage Send control keeps its accent icon legible and elevation restrained", () => {
  const lightTheme = stylesSource.slice(stylesSource.indexOf(":root[data-theme='light']"));

  assert.match(inputSource, /bg-agent text-foreground dark:text-primary-foreground shadow-control/);
  assert.match(lightTheme, /--control-shadow: (?:0 3px 10px rgb\(27 25 23 \/ 14%\)|none);/);
});

test("the Home mode selector is visible before repository selection and Plan mode uses the selected agent", () => {
  assert.match(controllerSource, /const captureMode = props\.onCapture !== undefined && selectedRepositoryId !== null;/);
  assert.doesNotMatch(controllerSource, /if \(captureMode\) return;\s*let cancelled = false;/);
  assert.doesNotMatch(composerSource, /\{!captureMode && \(/);
  assert.match(controllerSource, /props\.isUnavailable(?:\s*&&\s*!target\.terminalDestination)?/);
  assert.match(rootStateSource, /useHomeDraft/);
  assert.match(homeDraftSource, /const \[homeRepositoryId, setHomeRepositoryId\] = useState<string \| null>\(null\);/);
  assert.match(homeRegionSource, /<HomeComposer[\s\S]*?selectedRepositoryId=\{root\.homeDraft\.homeRepositoryId\}[\s\S]*?focusRequest=\{root\.homeDraft\.homeComposerFocusRequest\}/);
  assert.match(homeEntryFlowSource, /const selectedRepositoryId = options\.some\(\(repository\) => repository\.id === selectedRepositoryIdInput\)/);
  assert.match(homeComposerSource, /<TaskComposer[\s\S]*?scopeId=\{scopeId\}[\s\S]*?layout="home"[\s\S]*?reuseActiveConversation=\{false\}[\s\S]*?homeEntry=\{homeEntry\}/);
  assert.match(homeEntryFlowSource, /if \(workMode === 'plan'\) \{[\s\S]*?composeGoalObjective\(text, pastedText\)[\s\S]*?onStartFreeFlow\([\s\S]*?planningModePrompt\(composed\.objective\)/);
  assert.match(homeEntryFlowSource, /if \(repositoryId !== selectedRepositoryId && !homeTerminalAgent\) setHomeWorkMode\('plan'\);/);
  assert.match(taskComposerSource, /const capturesRepositoryWork = homeEntry\?\.selectedRepositoryId != null;/);
  assert.match(taskComposerSource, /\(!scopeId && !capturesRepositoryWork\) \|\| storageStalled/);
  assert.match(taskComposerSource, /onEnsureSession=\{\(request\) => onEnsureTaskSession\(scopeId, request, reuseActiveConversation\)\}/);
  assert.match(controllerSource, /const showWorkModeSelector = layout === 'home' && !!props\.onCapture && !!props\.onHomeWorkModeChange;/);
  assert.match(selectorRowSource, /showWorkModeSelector && \([\s\S]*?<ModeToggle/);
  assert.match(submissionSource, /if \(terminalRequiresRepository\) \{\s*setHomeNotice\('terminal-repository-required'\);/);
});

test("repository import enters Home before any worktree is created", () => {
  const importedRepositoryFlow = repositoryFlowSource.slice(
    repositoryFlowSource.indexOf('const startNewWorkForImportedRepository'),
    repositoryFlowSource.indexOf('const openRepositoryWithThread'),
  );
  assert.match(repositoryFlowSource, /export function useRepositoryFlow/);
  assert.match(importedRepositoryFlow, /setValue\(\(current\) => \(\{[\s\S]*repositories: \[repository,[\s\S]*await options\.confirmLeave\(\)[\s\S]*options\.goHomeForNewWork\(repository\.id\);/);
  assert.doesNotMatch(importedRepositoryFlow, /startCreateThreadWorktree/);
  assert.match(repositoryFlowSource, /const repository = await options\.operations\.runOperation\(await startRegisterRepository\(path\)\);[\s\S]*await startNewWorkForImportedRepository\(repository\);/);
  assert.match(shellRegionSource, /<ProjectFlowOverlays[\s\S]*?openGitHub=\{\{[\s\S]*?onCompleted: shell\.startNewWorkForImportedRepository,[\s\S]*?quickStart=\{\{[\s\S]*?onCompleted: shell\.startNewWorkForImportedRepository,/);
  assert.match(projectFlowOverlaysSource, /<OpenGitHubModal open=\{repositoryAction === 'github'\} \{\.\.\.openGitHub\} \/>/);
  assert.match(projectFlowOverlaysSource, /<QuickStartModal open=\{repositoryAction === 'quick-start'\} \{\.\.\.quickStart\} \/>/);
  assert.match(navigationSource, /const goHomeForNewWork = useCallback/);
  assert.doesNotMatch(shellRegionSource, /CadenceNewWork/);
});

test("a collapsed composer never paints a scrolled draft into its bottom gap", () => {
  // A textarea clips overflow at its padding box, so any bottom padding it
  // owns is painted over by text scrolled past the first line and sliced by
  // the card border. The gap therefore belongs to the form, outside the
  // scroll container.
  assert.doesNotMatch(controllerSource, /\(controlsExpanded \? ' pb-1' : ''\)/);
  assert.match(controllerSource, /\(presentation\.controlsExpanded \? '' : 'pb-4 '\)/);
  assert.match(inputSource, /absolute bottom-3 right-4 z-10 grid overflow-hidden/);
  assert.match(controllerSource, /const formClassName/);
  assert.match(inputSource, /className="flex items-center gap-1"/);
});

test("a captured outcome starts the selected Home work mode and clears the draft", () => {
  // Attached context and file attachments are cleared with the draft they were sent alongside.
  assert.match(
    submissionSource,
    /if \(captureMode\) \{[\s\S]*onCapture\?\.\([\s\S]*homeWorkMode[\s\S]*\);\s*clearDraft\(\);[\s\S]*return;\s*\}/,
  );
});

test("a Free flow draft is consumed once instead of leaking into a later conversation", () => {
  assert.match(contractsSource, /onInitialTextApplied\?: \(text: string\) => void;/);
  assert.match(draftStateSource, /onInitialTextApplied\?\.\(initialText\);/);
  assert.match(composerRuntimeSource, /onInitialTextApplied: home\.takePendingComposerText,/);
  assert.match(homeDraftSource, /setPendingComposerText\(\(current\) => current === text \? '' : current\);/);
});

test("outside interaction collapses the composer without discarding a draft", () => {
  assert.match(expandableSource, /composerRef = useRef<HTMLFormElement>\(null\)/);
  assert.match(expandableSource, /document\.addEventListener\('pointerdown', collapseWhenOutside, true\)/);
  assert.match(expandableSource, /!composerRef\.current\?\.contains\(event\.target\)/);
  assert.doesNotMatch(expandableSource, /if \(!value\.trim\(\)\) setExpanded\(false\)/);
  assert.doesNotMatch(expandableSource, /setText\(''\)[\s\S]{0,120}setExpanded\(false\)/);
});

test("internal pointer and focus movement keep the composer stable", () => {
  assert.match(controllerSource, /onPointerDownCapture: presentation\.expand/);
  assert.match(controllerSource, /onFocusCapture: presentation\.expand/);
  // Collapse is decided by the shared focus rule, which keeps the composer
  // open when the webview reports no next focus target. See composer-focus.ts.
  assert.match(expandableSource, /collapsesOnFocusOut\(\s*event\.relatedTarget,/);
  assert.match(expandableSource, /composer\.contains\(target\)/);
});

test("selectable coding harnesses load their native model catalog before showing the model selector", () => {
  assert.match(targetSource, /const \[modelsLoadingFor, setModelsLoadingFor\]/);
  assert.match(targetSource, /void onLoadModels\(nextHarnessId\)/);
  assert.match(targetSource, /if \(harnessId\) loadModels\(harnessId\)/);
  assert.match(pickerMenusSource, /Retry models/);
  assert.doesNotMatch(pickerSource, /disabled=\{modelsLoading/);
  assert.match(pickerSource, /harness\.capabilities\.modelSelection !== 'native_default_only'/);
});
