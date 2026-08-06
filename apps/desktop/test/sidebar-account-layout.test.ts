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

test("the Clerk account control is compact and spans the sidebar row", () => {
  assert.match(sidebarSource, /rootBox:\s*["'][^"']*w-full/);
  assert.match(sidebarSource, /userButtonBox:\s*["'][^"']*justify-between/);
  assert.match(
    sidebarSource,
    /userButtonAvatarBox:\s*["'][^"']*!h-5[^"']*!w-5/,
  );
  assert.match(sidebarSource, /userButtonPopoverCard:\s*["'][^"']*w-64/);
});
