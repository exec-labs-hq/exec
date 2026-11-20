import { expect, test } from "vitest";
import { parse, render } from "pele";
import { readFlowchart } from "../runtime/canvas-mermaid-flowchart.js";

function read(source: string) {
  const model = parse(source, { limit: 12_000, maxEdges: 120 });
  const diagram = render(model, { links: false, images: false, responsive: false, limit: 12_000, maxEdges: 120, outputLimit: 180_000 });
  if (model.type !== "flowchart") throw new Error("Expected a flowchart.");
  return readFlowchart(model, new DOMParser().parseFromString(diagram.svg, "image/svg+xml"), diagram.width, diagram.height);
}

test("a simple chain imports as native shapes and one connector for each edge", () => {
  const chain = read("flowchart TD\nA[Start] --> B{Ok?}\nB --> C(Done)");
  expect(chain?.nodes.map(node => [node.id, node.shape])).toEqual([["A", "RECTANGLE"], ["B", "POLYGON"], ["C", "RECTANGLE"]]);
  expect(chain?.nodes[2]?.radius).toBeGreaterThan(6);
  expect(chain?.edges).toEqual([
    { start: "A", end: "B", label: "", arrow: true, dashed: false },
    { start: "B", end: "C", label: "", arrow: true, dashed: false },
  ]);
});

test("a left-to-right chain with a decision stays native", () => {
  const chain = read("flowchart LR\n  A[Draft] --> B{Approved?}");
  expect(chain?.nodes.map(node => node.label)).toEqual(["Draft", "Approved?"]);
  expect(chain?.edges).toHaveLength(1);
});

test.each([
  ["a shape Canvas has no native form for", "flowchart TD\nA --> B{{Hex}}"],
  ["a stadium that a rectangle would misdraw", "flowchart TD\nA --> B([Pill])"],
  ["edges in both directions between two shapes", "flowchart TD\nA --> B\nB --> A"],
  ["an edge that bends around other shapes", "flowchart LR\nA --> B\nA --> C\nB --> C"],
  ["a thick edge", "flowchart TD\nA ==> B"],
  ["a cross arrowhead", "flowchart TD\nA --x B"],
  ["a two-way arrowhead", "flowchart TD\nA <--> B"],
  ["a self loop", "flowchart TD\nA --> A"],
  ["a subgraph", "flowchart TD\nsubgraph S\nA --> B\nend"],
  ["a label with markup", "flowchart TD\nA[\"one<br/>two\"] --> B"],
])("keeps %s as Pele's artwork", (_name, source) => {
  expect(read(source)).toBeNull();
});
