import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const sidebarSource = readFileSync(
  new URL("../ui/console/Sidebar.tsx", import.meta.url),
  "utf8",
);
const switcherSource = readFileSync(
  new URL("../ui/console/WorkspaceSwitcher.tsx", import.meta.url),
  "utf8",
);

test("the workspace switcher preserves the visible space in its label", () => {
  assert.doesNotMatch(
    switcherSource,
    /wordSpacing:\s*["']-/,
    "negative word spacing collapses `exec code` into `execode`",
  );
});

test("the workspace modes use a simple compact toggle", () => {
  assert.doesNotMatch(switcherSource, /SegmentedControl/);
  assert.doesNotMatch(switcherSource, />exec<\/span>/);
  assert.match(switcherSource, /role="group"/);
  assert.match(switcherSource, /aria-pressed=\{selected\}/);
  assert.match(switcherSource, /h-7[\s\S]*bg-muted[\s\S]*p-0\.5/);
  assert.match(switcherSource, /function PixelLabel/);
  assert.match(switcherSource, /shapeRendering="crispEdges"/);
  assert.match(switcherSource, /bg-accent text-foreground ring-1 ring-inset ring-border-strong/);
  assert.doesNotMatch(switcherSource, /bg-primary text-primary-foreground/);

  const code = switcherSource.indexOf("{ mode: 'code', label: 'code' }");
  const work = switcherSource.indexOf("{ mode: 'work', label: 'work' }");
  assert.ok(code >= 0 && work > code, "code must appear before work");
  assert.doesNotMatch(switcherSource, /aria-haspopup="listbox"|ChevronDownGlyph|workspace-mode-menu/);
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
