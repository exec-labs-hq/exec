import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const consoleSource = readFileSync(
  new URL("../ui/console/main.tsx", import.meta.url),
  "utf8",
);

test("the signed-in Clerk boundary keeps the Console root grid boxless", () => {
  const signedInBranch = consoleSource.match(
    /<Show when="signed-in">(?<content>[\s\S]*?)<\/Show>/,
  )?.groups?.content;

  assert.ok(signedInBranch, "signed-in Clerk branch is missing");
  assert.match(
    signedInBranch,
    /^\s*<CadenceProvider\b/,
    "a DOM wrapper around ExecConsoleApp collapses the root grid into one column",
  );
});
