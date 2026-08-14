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
