import { describe, expect, test } from "vitest";
import { nodeTypeLabel } from "../model/node-label.js";

describe("nodeTypeLabel", () => {
  test("capitalises only the first letter", () => {
    expect(nodeTypeLabel("RECTANGLE")).toBe("Rectangle");
    expect(nodeTypeLabel("GROUP")).toBe("Group");
  });

  test("turns underscores into spaces", () => {
    expect(nodeTypeLabel("BOOLEAN_OPERATION")).toBe("Boolean operation");
    expect(nodeTypeLabel("COMPONENT_SET")).toBe("Component set");
  });

  test("leaves an empty type empty", () => {
    expect(nodeTypeLabel("")).toBe("");
  });
});
