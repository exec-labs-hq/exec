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
  assert.equal(direct.length, 3,
    `panel state is set in ${direct.length} places; keep it inside the rule, split reconciliation, and workspace reset`);

  // The toggles ask the rule rather than flipping the state themselves.
  assert.match(consoleSource, /onClick=\{\(\) => showSidePanel\('left', !sidebarOpen\)\}/);
  assert.match(consoleSource, /onClick=\{\(\) => showSidePanel\('right', !rightPanel\)\}/);
});
