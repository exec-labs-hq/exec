import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const consoleSource = readFileSync(
  new URL("../ui/console/main.tsx", import.meta.url),
  "utf8",
);

const signedInBranch = (): string => {
  const content = consoleSource.match(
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
  const consoleApp = branch.indexOf("<ExecConsoleApp");
  const gateEnd = branch.indexOf("</OrganizationGate>");

  assert.ok(gateStart >= 0, "the organization gate is missing from the signed-in branch");
  assert.ok(
    gateStart < consoleApp && consoleApp < gateEnd,
    "ExecConsoleApp must render inside the organization gate",
  );
});

test("two side panels never share a split workspace", () => {
  // The rule lived in four call sites and one had drifted: opening the files
  // panel closed the sidebar, but opening the sidebar left the files panel
  // where it was. One function owns it now, and every caller goes through it.
  const rule = consoleSource.match(
    /const showSidePanel = useCallback\([\s\S]*?\}, \[hasWorkspaceSplit\]\);/,
  )?.[0];
  assert.ok(rule, "the side-panel rule must exist in one place");
  assert.match(rule, /filesPanelOpen: hasWorkspaceSplit && open \? false : current\.filesPanelOpen/);
  assert.match(rule, /sidebarOpen: hasWorkspaceSplit && open \? false : current\.sidebarOpen/);

  // Closing is never redirected: both panels may be shut at once.
  assert.ok(
    !/if \(!open\)/.test(rule),
    "closing one panel must never open or close the other",
  );

  // Outside the rule, only split reconciliation and workspace reset may touch
  // the paired state.
  const direct = [...consoleSource.matchAll(/setWorkspaceRailVisibility\(/g)];
  assert.ok(direct.length <= 6,
    `panel state is set in ${direct.length} places; keep it inside the rule, split reconciliation, and workspace reset`);

  // The toggles ask the rule rather than flipping the state themselves.
  assert.match(consoleSource, /onClick=\{\(\) => showSidePanel\('left', !sidebarOpen\)\}/);
  assert.match(consoleSource, /onClick=\{\(\) => showSidePanel\('right', !rightPanel\)\}/);
});

test("top bar header supports window dragging and double-click expand/shrink", () => {
  // Header element must bind mouse down for dragging and double click for toggling maximize
  assert.match(consoleSource, /<header[\s\S]*?onMouseDown=\{handleTitleBarMouseDown\}/);
  assert.match(consoleSource, /<header[\s\S]*?onDoubleClick=\{handleTitleBarDoubleClick\}/);
  assert.match(consoleSource, /<header[\s\S]*?className=\{[\s\S]*?select-none/);

  // Click handler must ignore clicks on interactive buttons and controls
  const mouseDownFn = consoleSource.match(
    /const handleTitleBarMouseDown = useCallback\([\s\S]*?\}, \[\]\);/,
  )?.[0];
  assert.ok(mouseDownFn, "handleTitleBarMouseDown must be defined");
  assert.match(mouseDownFn, /target\?\.closest\(/);
  assert.match(mouseDownFn, /toggleWindowMaximize\(\)/);
  assert.match(mouseDownFn, /startWindowDragging\(\)/);

  const dblClickFn = consoleSource.match(
    /const handleTitleBarDoubleClick = useCallback\([\s\S]*?\}, \[\]\);/,
  )?.[0];
  assert.ok(dblClickFn, "handleTitleBarDoubleClick must be defined");
  assert.match(dblClickFn, /toggleWindowMaximize\(\)/);
});

test("top bar center displays only the active file name without suffix", () => {
  // Center div renders topBarFileName conditionally
  assert.match(consoleSource, /\{topBarFileName && \(\s*<div[^>]*>\s*\{topBarFileName\}\s*<\/div>\s*\)\}/);

  // Active file tab logic extracts title only for file tabs (edit, diff, markdown)
  assert.match(consoleSource, /const activeFileTab = isLive[\s\S]*?isFileTab\(activeWorkspaceTab\)/);
  assert.match(consoleSource, /const topBarFileName = activeFileTab\?\.title \?\? null;/);

  // Does not display '- Exec' suffix or chat session names in top bar center
  assert.doesNotMatch(consoleSource, /\{windowTitle\}/);
});

test("ConsoleFallback is centered horizontally and vertically across the entire window", () => {
  const fallbackSource = readFileSync(
    new URL("../ui/console/ConsoleFallback.tsx", import.meta.url),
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
    new URL("../ui/console/WorkspaceTabs.tsx", import.meta.url),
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
  const threadPrimitives = readFileSync(
    new URL("../ui/console/turnlog/ThreadPrimitives.tsx", import.meta.url),
    "utf8",
  );
  const threadView = readFileSync(
    new URL("../ui/console/HarnessThreadView.tsx", import.meta.url),
    "utf8",
  );
  const toolCallRow = readFileSync(
    new URL("../ui/console/turnlog/ToolCallRow.tsx", import.meta.url),
    "utf8",
  );
  const outputView = readFileSync(
    new URL("../ui/console/editor/OutputView.tsx", import.meta.url),
    "utf8",
  );

  const taskCompletionSummary = readFileSync(
    new URL("../ui/console/TaskCompletionSummary.tsx", import.meta.url),
    "utf8",
  );

  // ThreadAssistantMessage centers on X-axis with mx-auto, contentAlign="center", and spans full width
  assert.match(threadPrimitives, /className="mx-auto w-full min-w-0 max-w-full break-words \[overflow-wrap:anywhere\] \[word-break:break-word\] text-transcript text-foreground"/);
  assert.match(threadPrimitives, /contentAlign="center"/);
  assert.doesNotMatch(threadPrimitives, /max-w-\[680px\] break-words text-transcript/);

  // TaskCompletionSummary spans full width instead of being capped at 680px
  assert.match(taskCompletionSummary, /className="w-full min-w-0 max-w-full rounded-card border border-border bg-card px-3 py-2.5"/);
  assert.doesNotMatch(taskCompletionSummary, /max-w-\[680px\]/);

  // Content blocks, activity traces, and user rows are also full width
  assert.match(threadView, /<div className="flex w-full min-w-0 max-w-full flex-col gap-1">/);
  assert.match(threadView, /<div key=\{item\.id\} className="flex w-full min-w-0 flex-col gap-2 items-end">/);
  assert.match(threadView, /<div key=\{item\.id\} className="mx-auto flex w-full min-w-0 flex-col gap-1.5">/);

  // Transcript container has min-h-full, centers on X-axis (mx-auto max-w-[820px])
  // Chat sessions start from the top on Y-axis (no my-auto on timeline), while empty/error placeholders center vertically
  assert.match(threadView, /className="mx-auto flex min-h-full w-full min-w-0 max-w-\[820px\] flex-col px-6 pt-3"/);
  assert.match(threadView, /my-auto flex flex-1 items-center justify-center/);
  assert.match(threadView, /<div className="flex w-full min-w-0 flex-col gap-3 py-3">/);
  assert.doesNotMatch(threadView, /<div className="my-auto flex w-full min-w-0 flex-col gap-3 py-3">/);

  // User message has capped fixed max-width and wraps long text cleanly
  assert.match(threadView, /max-w-\[min\(100%,520px\)\] break-words/);

  // ToolCallRow and OutputView support big outputs with robust text wrapping and scalable line gutters
  assert.match(toolCallRow, /whitespace-pre-wrap break-words \[overflow-wrap:anywhere\] \[word-break:break-word\]/);
  assert.match(outputView, /items-center justify-center text-center/);
  assert.match(outputView, /whitespace-pre-wrap break-words \[overflow-wrap:anywhere\] \[word-break:break-word\]/);
});


