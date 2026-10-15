import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { getCuratedTool } from "../src/table";

const mcp = "../../../../../apps/desktop/src-tauri/src/studio/mcp/";
const source = (file: string) => readFileSync(new URL(mcp + file, import.meta.url), "utf8");

/** Every host tool name native routes a public canvas tool to. */
function routedNames(): string[] {
  const text = ["route.rs", "route_variables.rs", "route_doors.rs"].map(source).join("\n");
  const names = [...text.matchAll(/(?:tool_call\(|tool:\s*)"([a-z_]+)"/g)].map((m) => m[1]);
  return [...new Set(names)];
}

describe("native route table and host tool table agree", () => {
  it("resolves every routed host tool", () => {
    const names = routedNames();
    expect(names.length).toBeGreaterThan(10);
    for (const name of names) expect(() => getCuratedTool(name), name).not.toThrow();
  });
});
