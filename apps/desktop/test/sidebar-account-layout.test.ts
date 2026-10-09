import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');
const sidebarHost = read('../ui/features/navigation/sidebar/SidebarHost.tsx');
const sidebarController = read('../ui/features/navigation/sidebar/useSidebarController.ts');
const repositoryPanel = read('../ui/features/navigation/sidebar/SidebarRepositoryPanel.tsx');
const repositoryGroup = read('../ui/features/navigation/sidebar/SidebarRepositoryGroup.tsx');
const devWorkspace = read('../ui/features/navigation/sidebar/SidebarDevWorkspace.tsx');
const secondaryWorktreeRow = read('../ui/features/navigation/sidebar/SidebarSecondaryWorktreeRow.tsx');
const tasksPanel = read('../ui/features/navigation/sidebar/SidebarTasksPanel.tsx');
const sidebarModel = read('../ui/features/navigation/sidebar/model.ts');
const accountButton = read('../ui/features/navigation/sidebar/SidebarAccountButton.tsx');
const repositoryMenu = read('../ui/features/projects/components/RepositoryMenu.tsx');
const activityCard = read('../ui/features/orchestration/components/ActivityCard.tsx');
const commandPalette = read('../ui/features/navigation/command-palette/ExecCommandPalette.tsx');
const paletteItems = read('../ui/features/navigation/command-palette/model/build-items.ts');
const paletteDestinations = read('../ui/features/navigation/command-palette/model/destinations.ts');
const homeEntryFlow = read('../ui/features/home/hooks/useHomeEntryFlow.ts');
const sidebarSource = [sidebarHost, sidebarController, repositoryPanel, repositoryGroup, devWorkspace, secondaryWorktreeRow, tasksPanel, sidebarModel, accountButton].join('\n');

test("the unified rail has no workspace mode switcher", () => {
  assert.doesNotMatch(sidebarSource, /WorkspaceSwitcher|WorkspaceMode|onModeChange|mode === 'work'/);
  assert.match(sidebarSource, /Projects/);
  assert.match(sidebarSource, /Tasks/);
  assert.match(sidebarSource, /exec\.rail\.panels\./);
  assert.match(sidebarSource, /aria-controls="sidebar-repositories"/);
  assert.match(sidebarSource, /aria-controls="sidebar-tasks"/);
  assert.match(sidebarSource, /PANEL_HEADER/);
  assert.match(sidebarSource, /font-semibold/);
  assert.match(sidebarSource, /grid-rows-\[auto_0fr\]/);
  assert.match(sidebarSource, /grid-rows-\[auto_1fr\]/);
  assert.doesNotMatch(sidebarSource, /border-y border-border px-2 py-1/);
  assert.match(sidebarSource, /if \(!activeThreadId\) return;/);
  assert.match(sidebarSource, /tasksCollapsed: true/);
  assert.match(sidebarController, /const openRepositoryTarget = useCallback\(\(target: string\): void =>/);
});

test("the unified rail defaults to tasks expanded and repositories collapsed", () => {
  assert.match(
    sidebarSource,
    /export const DEFAULT_PANELS: SidebarPanels = \{ repositoriesCollapsed: true, tasksCollapsed: false \};/,
    "a new rail should prioritize the Tasks list",
  );
  assert.match(sidebarSource, /useState\(DEFAULT_PANELS\)/);
  assert.match(sidebarSource, /setPanels\(DEFAULT_PANELS\)/);
  assert.match(sidebarSource, /selectedRepositoryId: string \| null;/);
  assert.match(sidebarSource, /if \(!selectedRepositoryId\) return;/);
  assert.match(sidebarSource, /\}, \[selectedRepositoryId\]\);/);
});

test("repository worktrees start collapsed when the Repositories drawer opens", () => {
  assert.match(
    sidebarSource,
    /const \[collapsed, setCollapsed\] = useState\(true\);/,
    "worktree visibility must always be an explicit user choice",
  );
});

test('Sidebar external actions use final feature ports', () => {
  assert.match(sidebarHost, /from '..\/command-palette\/ExecCommandPalette\.js';/);
  assert.match(repositoryPanel, /from '..\/..\/projects\/public\.js';/);
  assert.match(repositoryGroup, /from '..\/..\/orchestration\/public\.js';/);
  assert.match(read('../ui/features/navigation/sidebar/SidebarPrimaryActions.tsx'), /SquareKanban/);
  assert.match(devWorkspace, /from '..\/..\/orchestration\/model\/contracts\.js';/);
  assert.match(devWorkspace, /SidebarSecondaryWorktreeRow/);
  assert.match(secondaryWorktreeRow, /from '..\/..\/loops\/public\.js';/);
  assert.doesNotMatch(
    [sidebarHost, repositoryPanel, repositoryGroup, devWorkspace, secondaryWorktreeRow, read('../ui/features/navigation/sidebar/SidebarPrimaryActions.tsx')].join('\n'),
    /console\/(?:modals\/RepositoryMenu|orchestration\/ActivityCard|ExecCommandPalette|loops\/loop-ui|cadence\/cadence-model)/,
  );

  assert.match(repositoryMenu, /Start from scratch[\s\S]*Open Project[\s\S]*Clone from GitHub/);
  assert.match(repositoryMenu, /'Escape'[\s\S]*'ArrowDown'[\s\S]*'ArrowUp'/);
  assert.match(activityCard, /A worker needs your decision/);
  assert.match(activityCard, /onOpenWorker\(worker\)/);
  assert.match(commandPalette, /label="Search"/);
  assert.match(commandPalette, /placeholder="Search tasks, worktrees, projects, and pages"/);
  assert.match(commandPalette, /createPaletteSource\(items\)/);
  assert.match(commandPalette, /searchSource=\{source\}/);
  assert.match(paletteItems, /return \[\.\.\.taskItems, \.\.\.worktreeItems, \.\.\.projectItems, \.\.\.DESTINATION_ITEMS\]/);
  assert.match(paletteDestinations, /page\('plans', 'Plans', 'Go to', PlanGlyph\)/);
  assert.match(paletteDestinations, /action: \{ type: 'navigate', target \}/);
  assert.match(commandPalette, /if \(action\.type === 'navigate'\) onNavigate\(action\.target\)/);
  assert.doesNotMatch([repositoryMenu, activityCard, commandPalette, paletteItems, paletteDestinations].join('\n'), /console\//);
});

test("the unified home composer restores its Project picker with the shared prompt border", () => {
  const composerSource = readFileSync(
    new URL("../ui/features/conversations/composer/components/HarnessComposer.tsx", import.meta.url),
    "utf8",
  );
  const composerControllerSource = readFileSync(
    new URL("../ui/features/conversations/composer/hooks/useHarnessComposerController.ts", import.meta.url),
    "utf8",
  );
  const repositoryPickerSource = readFileSync(
    new URL("../ui/features/conversations/composer/components/ComposerRepositoryPicker.tsx", import.meta.url),
    "utf8",
  );
  const rootStateSource = readFileSync(
    new URL("../ui/app/console/composition/runtime/useConsoleRootState.ts", import.meta.url),
    "utf8",
  );
  const tokenSource = readFileSync(
    new URL("../ui/styles/index.css", import.meta.url),
    "utf8",
  );

  // The picker chooses a Project. `repository` remains the internal type name
  // and the Git object; it is not what this control is called.
  assert.match(repositoryPickerSource, /aria-label="Choose Project"/);
  assert.match(repositoryPickerSource, /'Projects'/);
  assert.match(repositoryPickerSource, /Do not use a Project/);
  assert.doesNotMatch(repositoryPickerSource, /\?\? 'Task'/);
  // The Home composer alone carries the primary ambient glow.
  // Drag-over also highlights the same border, so the check allows the drag variant.
  assert.match(
    composerControllerSource,
    /layout === 'home'\s*\? 'rounded-card border bg-card (?:px-4|pl-4 pr-1) shadow-home-composer focus-within:shadow-home-composer-focus ' \+ \((?:presentation\.focusCallout(?:\s*\|\|\s*attachmentInput\.dragOver)?) \? 'border-primary' : 'border-border-strong focus-within:border-border-strong'\)/,
  );
  assert.match(composerControllerSource, /(?:presentation\.focusCallout(?:\s*\|\|\s*attachmentInput\.dragOver)?) \? 'border-primary' : 'border-border-strong focus-within:border-border-strong'/);
  assert.match(tokenSource, /--shadow-home-composer: var\(--home-composer-shadow\)/);
  assert.match(tokenSource, /--shadow-home-composer-focus: var\(--home-composer-focus-shadow\)/);
  assert.doesNotMatch(composerControllerSource, /rounded-t-dock[^']*shadow-home-composer/);
  const homeDraftSource = readFileSync(
    new URL("../ui/features/home/hooks/useHomeDraft.ts", import.meta.url),
    "utf8",
  );
  assert.match(rootStateSource, /useHomeDraft/);
  assert.match(homeDraftSource, /useState<string \| null>\(null\)/);
  assert.match(homeEntryFlow, /const selectedRepositoryId = options\.some\(\(repository\) => repository\.id === selectedRepositoryIdInput\)/);
  // Changing repository returns to the default Plan mode, unless a Terminal agent has already
  // answered how the work happens: that answer must survive choosing where.
  assert.match(homeEntryFlow, /if \(repositoryId !== selectedRepositoryId && !homeTerminalAgent\) setHomeWorkMode\('plan'\);\s*setHomeRepositoryId\(repositoryId\);/);
});

test("a repository plus returns to Home without creating a worktree and focuses its prompt", () => {
  const composerSource = readFileSync(
    new URL("../ui/features/conversations/composer/components/HarnessComposer.tsx", import.meta.url),
    "utf8",
  );
  const composerPresentationSource = readFileSync(
    new URL("../ui/features/conversations/composer/hooks/useComposerPresentationState.ts", import.meta.url),
    "utf8",
  );
  const shellRegionSource = readFileSync(new URL('../ui/app/console/composition/ConsoleShellRegion.tsx', import.meta.url), 'utf8');
  const homeRegionSource = readFileSync(new URL('../ui/app/console/composition/ConsoleHomeRegion.tsx', import.meta.url), 'utf8');
  const homeDraftSource = readFileSync(
    new URL("../ui/features/home/hooks/useHomeDraft.ts", import.meta.url),
    "utf8",
  );

  assert.match(sidebarSource, /onStartRepositoryWork: \(repositoryId: string\) => void;/);
  assert.match(sidebarSource, /startRepositoryWork\(repository\.id\)/);
  assert.match(homeDraftSource, /const prepareRepositoryWork = useCallback\(\(repositoryId: string\): void => \{[\s\S]*setHomeRepositoryId\(repositoryId\);[\s\S]*setHomeWorkMode\('plan'\);[\s\S]*setHomeComposerFocusRequest\(\(request\) => request \+ 1\);/);
  assert.match(shellRegionSource, /onStartRepositoryWork: \(repositoryId\) => \{[\s\S]*root\.homeDraft\.prepareRepositoryWork\(repositoryId\);[\s\S]*shell\.navigate\('home'\);/);
  assert.match(homeRegionSource, /focusRequest=\{root\.homeDraft\.homeComposerFocusRequest\}/);
  assert.match(composerPresentationSource, /setFocusCallout\(true\);[\s\S]*inputRef\.current\?\.focus\(\);/);
  assert.match(composerPresentationSource, /onCollapse: \(\) => setFocusCallout\(false\)/);
  assert.match(composerPresentationSource, /inputRef\.current\?\.focus\(\);/);
});

test("the rail starts with primary navigation and section headers stay transparent on hover", () => {
  assert.doesNotMatch(
    sidebarSource,
    /aria-label="Search commands"/,
    "the duplicate icon-only search launcher must not reserve a header row",
  );

  const panelHeader = sidebarSource.slice(
    sidebarSource.indexOf("const PANEL_HEADER"),
    sidebarSource.indexOf("const COLLAPSED_COUNT"),
  );
  assert.doesNotMatch(
    panelHeader,
    /hover:bg-/,
    "Repositories and Tasks headers must remain transparent on hover",
  );
  assert.match(
    panelHeader,
    /pl-0 pr-1\.5/,
    "section chevrons must start at the left edge",
  );
  assert.match(
    sidebarSource,
    /items-center gap-1\.5 rounded-sm pl-1\.5 pr-1\.5 py-1/,
    "repository rows must form the next indentation step",
  );
  assert.match(
    sidebarSource,
    /py-1 pl-2\.5 pr-2 text-left/,
    "thread rows must remain the deepest indentation step",
  );
  assert.match(
    sidebarSource,
    /-mx-3 mt-2[^"]*border-t border-border[^"]*px-3 pt-2/,
    "the divider below Artifacts must span the sidebar width",
  );
  assert.match(
    sidebarSource,
    /transition-\[grid-template-rows,flex-grow,flex-basis,max-height,min-height,opacity\]/,
    "panel geometry must animate as one transition",
  );
  assert.match(sidebarSource, /grid-rows-\[auto_1fr\]/);
  assert.match(sidebarSource, /transition-opacity duration-\(--duration-wake\)/);
  assert.match(sidebarSource, /repositoriesCollapsed \? 'opacity-0' : 'opacity-100'/);
  assert.match(sidebarSource, /tasksCollapsed \? 'opacity-0' : 'opacity-100'/);
  assert.match(sidebarSource, /TaskConversationGlyph/);
  assert.doesNotMatch(
    sidebarSource.slice(sidebarSource.indexOf('id="sidebar-tasks"')),
    /<Icon icon=\{ThreadsGlyph\}/,
    "standalone task rows must use a chat glyph, not the workspace-thread glyph",
  );
});

// This test previously asserted the Clerk `UserButton` element overrides that
// made the sidebar row compact. Those descriptors are shared with the account
// modal, so the same overrides shrank the modal as well. Exec now owns the row
// and Clerk is styled only through variables, which is what these assertions
// protect instead.
test("the footer identity row combines account and workspace context", () => {
  assert.match(accountButton, /function SidebarAccountButton/);
  assert.match(
    sidebarSource,
    /className="group\/account flex h-10 w-full/,
    "the account row must match the rail's row geometry",
  );
  assert.match(sidebarSource, /useOrganization\(\)/);
  assert.match(sidebarSource, /bottom-\[calc\(100%\+6px\)\]/);
  assert.match(sidebarSource, /role="menuitemradio"/);
  assert.match(sidebarSource, /openUserProfile\(execClerkAppearance\(\)\)/);
});

test("the footer identity control uses a quiet focus state without an accent ring", () => {
  const accountControl = accountButton.slice(accountButton.indexOf("function SidebarAccountButton"));
  assert.doesNotMatch(accountControl, /focus-visible:ring/);
  assert.match(accountControl, /focus-visible:bg-muted/);
});

test("workspace menu hover never moves keyboard focus or exposes a native outline", () => {
  const accountControl = accountButton.slice(accountButton.indexOf("function SidebarAccountButton"));
  assert.doesNotMatch(accountControl, /onMouseEnter=\{\(\) => setFocused/);
  assert.ok(
    (accountControl.match(/\boutline-none\b/g) ?? []).length >= 5,
    "the trigger, menu, and all three menu-row variants must suppress the native accent outline",
  );
});
