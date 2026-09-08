import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const composerSource = readFileSync(
  new URL("../ui/console/HarnessComposer.tsx", import.meta.url),
  "utf8",
);
const stylesSource = readFileSync(
  new URL("../ui/styles/index.css", import.meta.url),
  "utf8",
);
const mainSource = readFileSync(
  new URL("../ui/console/main.tsx", import.meta.url),
  "utf8",
);
const expandableSource = readFileSync(
  new URL('../ui/console/useExpandableComposer.ts', import.meta.url),
  'utf8',
);
const pickerSource = readFileSync(
  new URL('../ui/console/HarnessModelPicker.tsx', import.meta.url),
  'utf8',
);

test("the expanded composer grows with its draft instead of reserving a fixed viewport-height box", () => {
  assert.match(composerSource, /useExpandableComposer/);
  assert.match(expandableSource, /useLayoutEffect\(\(\) => \{/);
  assert.match(expandableSource, /const minimum = controlsExpanded \? EXPANDED_TEXTAREA_MIN_HEIGHT : COLLAPSED_TEXTAREA_HEIGHT;/);
  assert.match(expandableSource, /input\.style\.height = '0px';/);
  assert.match(expandableSource, /Math\.min\(input\.scrollHeight, maximum\)/);
  assert.match(expandableSource, /input\.style\.overflowY = input\.scrollHeight > maximum \? 'auto' : 'hidden';/);
  assert.match(composerSource, /controlsExpanded \? 'pl-0 pr-12' : 'px-0'/);
  assert.doesNotMatch(composerSource, /EXPANDED_INPUT_HEIGHT/);
});

test("the light homepage Send control keeps its accent icon legible and elevation restrained", () => {
  const lightTheme = stylesSource.slice(stylesSource.indexOf(":root[data-theme='light']"));

  assert.match(composerSource, /bg-agent text-foreground dark:text-primary-foreground shadow-control/);
  assert.match(lightTheme, /--control-shadow: 0 3px 10px rgb\(27 25 23 \/ 14%\);/);
});

test("the Home mode selector is visible before repository selection and Plan asks for a repository", () => {
  assert.match(composerSource, /const captureMode = onCapture !== undefined && selectedRepositoryId !== null;/);
  assert.doesNotMatch(composerSource, /if \(captureMode\) return;\s*let cancelled = false;/);
  assert.doesNotMatch(composerSource, /\{!captureMode && \(/);
  assert.match(composerSource, /isUnavailable \|\| !harnessId\) return;/);
  assert.match(composerSource, /isUnavailable \|\| !harnessId;/);
  assert.match(composerSource, /bg-agent text-foreground dark:text-primary-foreground shadow-control/);
  assert.match(mainSource, /const \[homeRepositoryId, setHomeRepositoryId\] = useState<string \| null>\(null\);/);
  assert.match(mainSource, /repositoryOptions\.some\(\(repository\) => repository\.id === homeRepositoryId\)/);
  assert.match(mainSource, /return renderTaskComposer\(taskState\.scopeId, 'home', false, \{/);
  assert.match(mainSource, /selectedRepositoryId,/);
  assert.match(mainSource, /onCapture: \(text, workMode\) => \{[\s\S]*startPlanFlow\(selectedRepositoryId, text\);[\s\S]*startFreeFlow\(/);
  assert.match(mainSource, /if \(repositoryId !== selectedRepositoryId\) setHomeWorkMode\('plan'\);/);
  assert.match(mainSource, /const capturesRepositoryWork = homeEntry\?\.selectedRepositoryId != null;/);
  assert.match(mainSource, /\(!scopeId && !capturesRepositoryWork\) \|\| storageHealth === 'stalled'/);
  assert.match(mainSource, /onEnsureSession=\{\(request\) => ensureTaskHarnessSession\(/);
  assert.match(composerSource, /const showWorkModeSelector = layout === 'home' && !!onCapture && !!onHomeWorkModeChange;/);
  assert.match(composerSource, /setHomeNotice\('terminal-repository-required'\);/);
});

test("repository import enters Home before any worktree is created", () => {
  assert.match(mainSource, /const startNewWorkForImportedRepository = async \(repository: Repository\): Promise<void> => \{[\s\S]*goHomeForNewWork\(repository\.id\);/);
  assert.match(mainSource, /startNewWorkForImportedRepository\(await runRepositoryOperation\(await startRegisterRepository\(path\)\)\)/);
  assert.match(mainSource, /onCompleted=\{startNewWorkForImportedRepository\}/);
  assert.match(mainSource, /const goHomeForNewWork = useCallback/);
  assert.doesNotMatch(mainSource, /CadenceNewWork/);
});

test("a collapsed composer never paints a scrolled draft into its bottom gap", () => {
  // A textarea clips overflow at its padding box, so any bottom padding it
  // owns is painted over by text scrolled past the first line and sliced by
  // the card border. The gap therefore belongs to the form, outside the
  // scroll container.
  const textarea = composerSource.slice(composerSource.indexOf('<textarea'));
  assert.doesNotMatch(composerSource, /\(controlsExpanded \? ' pb-1' : ''\)/);
  assert.match(composerSource, /\(controlsExpanded \? '' : 'pb-4 '\)/);
  assert.match(composerSource, /absolute bottom-3 right-4 z-10 grid overflow-hidden/);
  assert.match(composerSource, /Expanded actions\s+\/\/ are an overlay, never a second layout row beneath the textarea\./);
  assert.match(composerSource, /className="flex items-center gap-1"/);
});

test("a captured outcome starts the selected Home work mode and clears the draft", () => {
  // Attached context and file attachments are cleared with the draft they were sent alongside.
  assert.match(
    composerSource,
    /if \(captureMode\) \{\s*onCapture\?\.\(value, homeWorkMode\);\s*setText\(''\);\s*(?:setAttachments\(\[\]\);\s*)?onContextConsumed\?\.\(\);\s*return;\s*\}/,
  );
});

test("a Free flow draft is consumed once instead of leaking into a later conversation", () => {
  assert.match(composerSource, /onInitialTextApplied\?: \(text: string\) => void;/);
  assert.match(composerSource, /onInitialTextApplied\?\.\(initialText\);/);
  assert.match(mainSource, /setPendingComposerText\(\(current\) => current === text \? '' : current\);/);
});

test("outside interaction collapses the composer without discarding a draft", () => {
  assert.match(expandableSource, /composerRef = useRef<HTMLFormElement>\(null\)/);
  assert.match(expandableSource, /document\.addEventListener\('pointerdown', collapseWhenOutside, true\)/);
  assert.match(expandableSource, /!composerRef\.current\?\.contains\(event\.target\)/);
  assert.doesNotMatch(expandableSource, /if \(!value\.trim\(\)\) setExpanded\(false\)/);
  assert.doesNotMatch(expandableSource, /setText\(''\)[\s\S]{0,120}setExpanded\(false\)/);
});

test("internal pointer and focus movement keep the composer stable", () => {
  assert.match(composerSource, /onPointerDownCapture=\{expand\}/);
  assert.match(composerSource, /onFocusCapture=\{expand\}/);
  // Collapse is decided by the shared focus rule, which keeps the composer
  // open when the webview reports no next focus target. See composer-focus.ts.
  assert.match(expandableSource, /collapsesOnFocusOut\(\s*event\.relatedTarget,/);
  assert.match(expandableSource, /composer\.contains\(target\)/);
});

test("selectable coding harnesses load their native model catalog before showing the model selector", () => {
  assert.match(composerSource, /const \[modelsLoadingFor, setModelsLoadingFor\]/);
  assert.match(composerSource, /void onLoadModels\(nextHarnessId\)/);
  assert.match(composerSource, /if \(harnessId\) loadModels\(harnessId\)/);
  assert.match(pickerSource, /Retry models/);
  assert.doesNotMatch(pickerSource, /disabled=\{modelsLoading/);
  assert.match(pickerSource, /harness\.capabilities\.modelSelection !== 'native_default_only'/);
});
