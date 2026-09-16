import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const consoleEntrySource = readFileSync(
  new URL("../ui/app/console/entry.tsx", import.meta.url),
  "utf8",
);
const runtimeFeaturesSource = readFileSync(new URL('../ui/app/console/composition/ConsoleRuntimeFeatures.tsx', import.meta.url), 'utf8');
const shellRegionSource = readFileSync(new URL('../ui/app/console/composition/ConsoleShellRegion.tsx', import.meta.url), 'utf8');
const composerRuntimeSource = readFileSync(new URL('../ui/app/console/composition/runtime/useConsoleComposerRuntime.ts', import.meta.url), 'utf8');
const workspaceRuntimeSource = readFileSync(new URL('../ui/app/console/composition/runtime/useConsoleWorkspaceRuntime.ts', import.meta.url), 'utf8');
const authRootSource = readFileSync(
  new URL("../ui/app/console/providers/ConsoleAuthRoot.tsx", import.meta.url),
  "utf8",
);
const titleBarInteractionsSource = readFileSync(
  new URL("../ui/app/console/shell/useTitleBarInteractions.ts", import.meta.url),
  "utf8",
);
const titleBarSource = readFileSync(
  new URL("../ui/app/console/shell/ConsoleTitleBar.tsx", import.meta.url),
  "utf8",
);
const workspaceRailControlsSource = readFileSync(
  new URL("../ui/features/workspace/layout/useWorkspaceRailControls.ts", import.meta.url),
  "utf8",
);
const workspaceLayoutSource = readFileSync(
  new URL("../ui/features/workspace/hooks/useWorkspaceLayout.ts", import.meta.url),
  "utf8",
);
const workspaceRailSelectorsSource = readFileSync(
  new URL("../ui/features/workspace/layout/workspace-rail-selectors.ts", import.meta.url),
  "utf8",
);

const signedInBranch = (): string => {
  const content = authRootSource.match(
    /<Show when="signed-in">(?<content>[\s\S]*?)<\/Show>/,
  )?.groups?.content;
  assert.ok(content, "signed-in Clerk branch is missing");
  return content;
};

test("the signed-in Clerk boundary keeps the Console root grid boxless", () => {
  // #root owns the Console grid, so any DOM element between the signed-in
  // boundary and ExecConsoleApp would place the entire shell in the sidebar
  // column. Context providers and components that render a fragment are fine;
  // an intrinsic element is not.
  const domElement = signedInBranch().match(/<[a-z][a-zA-Z0-9-]*[\s/>]/);
  assert.equal(
    domElement,
    null,
    `a DOM wrapper around ExecConsoleApp collapses the root grid into one column: ${domElement?.[0] ?? ""}`,
  );
});

test("the Console cannot render without an active cloud Workspace", () => {
  // AC1: an authenticated person must have one active Workspace before the
  // normal Console renders. The gate renders its children only in the ready
  // state, so ExecConsoleApp must sit inside it.
  const branch = signedInBranch();
  const gateStart = branch.indexOf("<OrganizationGate>");
  const consoleChildren = branch.indexOf("{children}");
  const gateEnd = branch.indexOf("</OrganizationGate>");
  const rootStart = consoleEntrySource.indexOf("<ConsoleAuthRoot>");
  const consoleApp = consoleEntrySource.indexOf("<ExecConsoleApp", rootStart);
  const rootEnd = consoleEntrySource.indexOf("</ConsoleAuthRoot>", consoleApp);

  assert.ok(gateStart >= 0, "the organization gate is missing from the signed-in branch");
  assert.ok(
    gateStart < consoleChildren && consoleChildren < gateEnd,
    "the delegated Console child must render inside the organization gate",
  );
  assert.ok(
    rootStart < consoleApp && consoleApp < rootEnd,
    "ExecConsoleApp must be passed as the ConsoleAuthRoot child",
  );
});

test("two side panels never share a split workspace", () => {
  // The rule lived in four call sites and one had drifted: opening the files
  // panel closed the sidebar, but opening the sidebar left the files panel
  // where it was. One function owns it now, and every caller goes through it.
  assert.match(workspaceRuntimeSource, /useWorkspaceLayout,/);
  assert.match(workspaceRuntimeSource, /from '\.\.\/\.\.\/\.\.\/\.\.\/features\/workspace\/public\.js'/);
  assert.match(workspaceRuntimeSource, /const layout = useWorkspaceLayout\(\{[\s\S]*?hasActiveThread: activeThread !== null,[\s\S]*?isLive: root\.routeState\.isLive,[\s\S]*?workspaceTabs: tabs\.workspaceTabs,/);
  assert.match(workspaceLayoutSource, /selectWorkspaceRailVisibility\(workspaceRailVisibility\)/);
  assert.match(workspaceLayoutSource, /useWorkspaceRailControls\(\{[\s\S]*?hasActiveThread,[\s\S]*?hasWorkspaceSplit: split\.hasWorkspaceSplit,[\s\S]*?isLive,[\s\S]*?setGitChangesRequest,[\s\S]*?setReviewRequest,[\s\S]*?setWorkspaceRailVisibility,[\s\S]*?visibility: workspaceRailVisibility,/);
  assert.match(workspaceRailControlsSource, /nextWorkspaceRailVisibility\(current, side, open, hasWorkspaceSplit\)/);
  assert.match(workspaceRailSelectorsSource, /filesPanelOpen: hasWorkspaceSplit && open \? false : current\.filesPanelOpen/);
  assert.match(workspaceRailSelectorsSource, /sidebarOpen: hasWorkspaceSplit && open \? false : current\.sidebarOpen/);
  assert.match(workspaceRailControlsSource, /reconcileWorkspaceRailVisibility\(current, hasWorkspaceSplit\)/);

  // Closing is never redirected: both panels may be shut at once.
  assert.ok(
    !/if \(!open\)/.test(workspaceRailSelectorsSource),
    "closing one panel must never open or close the other",
  );

  // The controls ask the rule rather than flipping panel state themselves.
  assert.match(shellRegionSource, /<ConsoleTitleBar[\s\S]*?onToggleSidebar=\{\(\) => workspace\.showSidePanel\('left', !workspace\.sidebarOpen\)\}/);
  assert.match(shellRegionSource, /<ConsoleTitleBar[\s\S]*?onToggleFilesPanel=\{\(\) => workspace\.showSidePanel\('right', !workspace\.rightPanel\)\}/);
  assert.match(titleBarSource, /onClick=\{onToggleSidebar\}/);
  assert.match(titleBarSource, /onClick=\{onToggleFilesPanel\}/);
});

test("top bar header supports window dragging and double-click expand/shrink", () => {
  // Header element must bind mouse down for dragging and double click for toggling maximize
  assert.match(titleBarSource, /<header[\s\S]*?onMouseDown=\{onMouseDown\}/);
  assert.match(titleBarSource, /<header[\s\S]*?onDoubleClick=\{onDoubleClick\}/);
  assert.match(titleBarSource, /<header[\s\S]*?className=\{[\s\S]*?select-none/);
  assert.match(runtimeFeaturesSource, /const \{ handleTitleBarDoubleClick, handleTitleBarMouseDown \} = useTitleBarInteractions\(\);/);
  assert.match(shellRegionSource, /<ConsoleTitleBar[\s\S]*?onMouseDown=\{onTitleBarMouseDown\}[\s\S]*?onDoubleClick=\{onTitleBarDoubleClick\}/);

  // Click handler must ignore clicks on interactive buttons and controls
  const mouseDownFn = titleBarInteractionsSource.match(
    /const handleTitleBarMouseDown = useCallback\([\s\S]*?\}, \[\]\);/,
  )?.[0];
  assert.ok(mouseDownFn, "handleTitleBarMouseDown must be defined");
  assert.match(mouseDownFn, /target\?\.closest\(/);
  assert.match(mouseDownFn, /toggleWindowMaximize\(\)/);
  assert.match(mouseDownFn, /startWindowDragging\(\)/);

  const dblClickFn = titleBarInteractionsSource.match(
    /const handleTitleBarDoubleClick = useCallback\([\s\S]*?\}, \[\]\);/,
  )?.[0];
  assert.ok(dblClickFn, "handleTitleBarDoubleClick must be defined");
  assert.match(dblClickFn, /toggleWindowMaximize\(\)/);
});

test("top bar center displays only the active file name without suffix", () => {
  // Center div renders topBarFileName conditionally
  assert.match(titleBarSource, /\{title && \(\s*<div[^>]*>\s*\{title\}\s*<\/div>\s*\)\}/);
  assert.match(shellRegionSource, /<ConsoleTitleBar[\s\S]*?title=\{ports\.composer\.topBarFileName\}/);

  // Active file tab logic extracts title only for file tabs (edit, diff, markdown)
  assert.match(composerRuntimeSource, /const activeFileTab = root\.routeState\.isLive[\s\S]*?isFileTab\(workspace\.activeWorkspaceTab\)/);
  assert.match(composerRuntimeSource, /topBarFileName: activeFileTab\?\.title \?\? null,/);

  // Does not display '- Exec' suffix or chat session names in top bar center
  assert.doesNotMatch(shellRegionSource, /\{windowTitle\}/);
});

test("the title bar preserves traffic-light clearance and every navigation control contract", () => {
  assert.match(titleBarSource, /isFullscreen \? 'pl-2' : 'pl-\[80px\]'/);
  assert.match(titleBarSource, /disabled=\{!canBack\}/);
  assert.match(titleBarSource, /disabled=\{!canForward\}/);
  assert.match(titleBarSource, /aria-label="Toggle files panel"[\s\S]*?aria-pressed=\{filesPanelOpen\}/);
  assert.match(titleBarSource, /<NotificationBell active=\{notificationsActive\} onOpen=\{onOpenNotifications\} \/>/);
  assert.match(titleBarSource, /aria-label=\{themeMode === 'dark' \? 'Switch to light theme' : 'Switch to dark theme'\}/);
  assert.match(titleBarSource, /aria-label="Usage across projects"[\s\S]*?aria-pressed=\{allProjectsUsageActive\}/);
  assert.match(titleBarSource, /aria-label=\{settingsActive \? 'Close settings' : 'Settings'\}/);
});

test("ConsoleFallback is centered horizontally and vertically across the entire window", () => {
  const fallbackSource = readFileSync(
    new URL("../ui/app/console/shell/ConsoleFallback.tsx", import.meta.url),
    "utf8",
  );

  // Must span all grid columns in #root and break out of any parent bounds
  assert.match(fallbackSource, /col-span-full/);
  assert.match(fallbackSource, /fixed inset-0/);
  assert.match(fallbackSource, /w-full/);
  assert.match(fallbackSource, /h-full/);

  // Must center its content both horizontally and vertically
  assert.match(fallbackSource, /items-center/);
  assert.match(fallbackSource, /justify-center/);
  assert.match(fallbackSource, /text-center/);
});

test("WorkspaceTabs does not render purple rings or borders on tabs", () => {
  const tabsSource = readFileSync(
    new URL("../ui/features/workspace/tabs/WorkspaceTabStripList.tsx", import.meta.url),
    "utf8",
  );

  // Tabs must not render purple focus rings (ring-agent / ring-primary)
  assert.doesNotMatch(
    tabsSource,
    /focus-visible:ring-agent/,
    "workspace tabs must not display purple focus ring-agent borders",
  );
  assert.doesNotMatch(
    tabsSource,
    /focus-visible:ring-primary/,
    "workspace tabs must not display purple focus ring-primary borders",
  );

  // Tab button has select-none and outline-none
  assert.match(tabsSource, /<button[\s\S]*?className=\{[\s\S]*?select-none/);
  assert.match(tabsSource, /<button[\s\S]*?className=\{[\s\S]*?outline-none/);
});

test("assistant chat spans full width and centers in the central pane with robust wrapping", () => {
  const threadAssistantMessage = readFileSync(
    new URL("../ui/features/conversations/transcript/components/ThreadAssistantMessage.tsx", import.meta.url),
    "utf8",
  );
  const threadView = readFileSync(
    new URL("../ui/features/conversations/transcript/components/HarnessThreadTimeline.tsx", import.meta.url),
    "utf8",
  );
  const genericContentBlocks = readFileSync(
    new URL("../ui/features/conversations/transcript/components/GenericContentBlocks.tsx", import.meta.url),
    "utf8",
  );
  const transcriptItem = readFileSync(
    new URL("../ui/features/conversations/transcript/components/TranscriptItem.tsx", import.meta.url),
    "utf8",
  );
  const transcriptTurn = readFileSync(
    new URL("../ui/features/conversations/transcript/components/TranscriptTurn.tsx", import.meta.url),
    "utf8",
  );
  const transcriptViewport = readFileSync(
    new URL("../ui/features/conversations/transcript/components/TranscriptViewport.tsx", import.meta.url),
    "utf8",
  );
  const toolCallRow = readFileSync(
    new URL("../ui/features/conversations/transcript/components/ToolPayloadCodeBlock.tsx", import.meta.url),
    "utf8",
  );
  const outputView = readFileSync(
    new URL("../ui/features/workspace/documents/output/OutputView.tsx", import.meta.url),
    "utf8",
  );

  const taskCompletionSummary = readFileSync(
    new URL("../ui/features/conversations/transcript/components/TaskCompletionSummary.tsx", import.meta.url),
    "utf8",
  );

  // ThreadAssistantMessage centers on X-axis with mx-auto, contentAlign="center", and spans full width
  assert.match(threadAssistantMessage, /className="mx-auto w-full min-w-0 max-w-full break-words \[overflow-wrap:anywhere\] \[word-break:break-word\] text-transcript text-foreground"/);
  assert.match(threadAssistantMessage, /contentAlign="center"/);
  assert.doesNotMatch(threadAssistantMessage, /max-w-\[680px\] break-words text-transcript/);

  // TaskCompletionSummary spans full width instead of being capped at 680px
  assert.match(taskCompletionSummary, /className="w-full min-w-0 max-w-full rounded-card border border-border bg-card px-3 py-2.5"/);
  assert.doesNotMatch(taskCompletionSummary, /max-w-\[680px\]/);

  // Content blocks, activity traces, and user rows are also full width
  assert.match(threadView, /import \{ TranscriptItem \} from '.\/TranscriptItem\.js';/);
  assert.match(threadView, /<TranscriptTurn\s+key=\{entry\.id\}/);
  assert.match(transcriptTurn, /<TranscriptItem\s+key=\{item\.id\}/);
  assert.match(transcriptItem, /<GenericContentBlocks item=\{item\} ArtifactBlock=\{ArtifactOutputBlock\} \/>/);
  assert.match(genericContentBlocks, /<div className="flex w-full min-w-0 max-w-full flex-col gap-1">/);
  assert.match(transcriptItem, /<div className="flex w-full min-w-0 flex-col gap-2 items-end">/);
  assert.match(transcriptItem, /<div className="mx-auto flex w-full min-w-0 flex-col gap-1.5">/);

  // Transcript container has min-h-full, centers on X-axis (mx-auto max-w-[820px])
  // Chat sessions start from the top on Y-axis (no my-auto on timeline), while empty/error placeholders center vertically
  assert.match(threadView, /import \{ ThreadAssistantMessage \} from '.\/ThreadAssistantMessage\.js';/);
  assert.match(transcriptViewport, /className="mx-auto flex min-h-full w-full min-w-0 max-w-\[820px\] flex-col px-6 pt-3"/);
  assert.match(transcriptViewport, /my-auto flex flex-1 items-center justify-center/);
  assert.match(transcriptViewport, /<div className="flex w-full min-w-0 flex-col gap-3 py-3">/);
  assert.doesNotMatch(transcriptViewport, /<div className="my-auto flex w-full min-w-0 flex-col gap-3 py-3">/);

  // User message has capped fixed max-width and wraps long text cleanly
  assert.match(transcriptItem, /max-w-\[min\(100%,520px\)\] break-words/);

  // ToolCallRow and OutputView support big outputs with robust text wrapping and scalable line gutters
  assert.match(toolCallRow, /whitespace-pre-wrap break-words \[overflow-wrap:anywhere\] \[word-break:break-word\]/);
  assert.match(outputView, /items-center justify-center text-center/);
  assert.match(outputView, /whitespace-pre-wrap break-words \[overflow-wrap:anywhere\] \[word-break:break-word\]/);
});
