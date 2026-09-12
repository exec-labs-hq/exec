import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const sidebarSource = readFileSync(
  new URL("../ui/console/Sidebar.tsx", import.meta.url),
  "utf8",
);

test("the unified rail has no workspace mode switcher", () => {
  assert.doesNotMatch(sidebarSource, /WorkspaceSwitcher|WorkspaceMode|onModeChange|mode === 'work'/);
  assert.match(sidebarSource, /Repositories/);
  assert.match(sidebarSource, /Tasks/);
  assert.match(sidebarSource, /exec\.rail\.panels\./);
  assert.match(sidebarSource, /aria-controls="sidebar-repositories"/);
  assert.match(sidebarSource, /aria-controls="sidebar-tasks"/);
  assert.match(sidebarSource, /PANEL_HEADER/);
  assert.match(sidebarSource, /font-semibold uppercase/);
  assert.match(sidebarSource, /grid-rows-\[auto_0fr\]/);
  assert.match(sidebarSource, /grid-rows-\[auto_1fr\]/);
  assert.doesNotMatch(sidebarSource, /border-y border-border px-2 py-1/);
  assert.match(sidebarSource, /if \(!activeThreadId\) return;/);
  assert.match(sidebarSource, /tasksCollapsed: true/);
  assert.match(sidebarSource, /const openRepositoryTarget = \(target: string\): void =>/);
});

test("the unified rail defaults to tasks expanded and repositories collapsed", () => {
  assert.match(
    sidebarSource,
    /const DEFAULT_PANELS = \{ repositoriesCollapsed: true, tasksCollapsed: false \};/,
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

test("the unified home composer restores its Project picker with the shared prompt border", () => {
  const composerSource = readFileSync(
    new URL("../ui/console/HarnessComposer.tsx", import.meta.url),
    "utf8",
  );
  const consoleSource = readFileSync(
    new URL("../ui/console/main.tsx", import.meta.url),
    "utf8",
  );
  const tokenSource = readFileSync(
    new URL("../ui/styles/index.css", import.meta.url),
    "utf8",
  );

  // The picker chooses a Project. `repository` remains the internal type name
  // and the Git object; it is not what this control is called.
  assert.match(composerSource, /aria-label="Choose Project"/);
  assert.match(composerSource, /'Projects'/);
  assert.match(composerSource, /Do not use a Project/);
  assert.doesNotMatch(composerSource, /\?\? 'Task'/);
  // The Home composer alone carries the primary ambient glow.
  // Drag-over also highlights the same border, so the check allows the drag variant.
  assert.match(
    composerSource,
    /layout === 'home'\s*\? 'rounded-card border bg-card (?:px-4|pl-4 pr-1) shadow-home-composer focus-within:shadow-home-composer-focus ' \+ \((?:focusCallout(?:\s*\|\|\s*dragOver)?) \? 'border-primary' : 'border-border-strong focus-within:border-border-strong'\)/,
  );
  assert.match(composerSource, /(?:focusCallout(?:\s*\|\|\s*dragOver)?) \? 'border-primary' : 'border-border-strong focus-within:border-border-strong'/);
  assert.match(tokenSource, /--shadow-home-composer: var\(--home-composer-shadow\)/);
  assert.match(tokenSource, /--shadow-home-composer-focus: var\(--home-composer-focus-shadow\)/);
  assert.doesNotMatch(composerSource, /rounded-t-dock[^']*shadow-home-composer/);
  assert.match(consoleSource, /const \[homeRepositoryId, setHomeRepositoryId\] = useState<string \| null>\(null\)/);
  assert.match(consoleSource, /const selectedRepositoryId = repositoryOptions\.some\(\(repository\) => repository\.id === homeRepositoryId\)/);
  // Changing repository returns to Plan, unless a Terminal agent has already
  // answered how the work happens: that answer must survive choosing where.
  assert.match(consoleSource, /if \(repositoryId !== selectedRepositoryId && !homeTerminalAgent\) setHomeWorkMode\('plan'\);\s*setHomeRepositoryId\(repositoryId\);/);
});

test("a repository plus returns to Home without creating a worktree and focuses its prompt", () => {
  const composerSource = readFileSync(
    new URL("../ui/console/HarnessComposer.tsx", import.meta.url),
    "utf8",
  );
  const consoleSource = readFileSync(
    new URL("../ui/console/main.tsx", import.meta.url),
    "utf8",
  );

  assert.match(sidebarSource, /onStartRepositoryWork: \(repositoryId: string\) => void;/);
  assert.match(sidebarSource, /onStartRepositoryWork\(p\.id\);/);
  assert.match(consoleSource, /const startRepositoryWork = useCallback\(\(repositoryId: string\): void => \{[\s\S]*setHomeRepositoryId\(repositoryId\);[\s\S]*setHomeComposerFocusRequest\(\(request\) => request \+ 1\);[\s\S]*navigate\('home'\);/);
  assert.match(consoleSource, /onStartRepositoryWork=\{startRepositoryWork\}/);
  assert.match(consoleSource, /focusRequest: homeComposerFocusRequest,/);
  assert.match(composerSource, /setFocusCallout\(true\);[\s\S]*inputRef\.current\?\.focus\(\);/);
  assert.match(composerSource, /onCollapse: \(\) => setFocusCallout\(false\)/);
  assert.match(composerSource, /inputRef\.current\?\.focus\(\);/);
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
    /items-center gap-1\.5 rounded-sm pl-3 pr-1\.5 py-1/,
    "repository rows must form the next indentation step",
  );
  assert.match(
    sidebarSource,
    /py-1 pl-6 text-left/,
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
  assert.match(sidebarSource, /function AccountButton/);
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
  const accountControl = sidebarSource.slice(sidebarSource.indexOf("function AccountButton"));
  assert.doesNotMatch(accountControl, /focus-visible:ring/);
  assert.match(accountControl, /focus-visible:bg-muted/);
});

test("workspace menu hover never moves keyboard focus or exposes a native outline", () => {
  const accountControl = sidebarSource.slice(sidebarSource.indexOf("function AccountButton"));
  assert.doesNotMatch(accountControl, /onMouseEnter=\{\(\) => setFocused/);
  assert.ok(
    (accountControl.match(/\boutline-none\b/g) ?? []).length >= 5,
    "the trigger, menu, and all three menu-row variants must suppress the native accent outline",
  );
});
