import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createProjectDoc, projectDocFrom } from "@exec-studio/sync";
import { claimRoot, markTreeFormat } from "@exec-studio/sync/tree/fields";
import { add } from "../../project/tests/fixture";
import { candidateUpdate } from "../src/document-validation";

const cleanups: (() => void)[] = [];
afterEach(() =>
  cleanups
    .splice(0)
    .reverse()
    .forEach((cleanup) => cleanup()),
);

function fixture() {
  const project = createProjectDoc({
    id: "cp_validation",
    title: "Validation",
  });
  add(project, "0:0", "FRAME", null, {
    name: "Document",
    width: 0,
    height: 0,
  });
  claimRoot(project.meta, "0:0");
  markTreeFormat(project.meta);
  add(project, "0:1", "CANVAS", "0:0");
  project.pages.insert(0, ["0:1"]);
  add(project, "12:1", "RECTANGLE", "0:1");
  const copy = projectDocFrom(new Y.Doc());
  Y.applyUpdate(copy.doc, Y.encodeStateAsUpdate(project.doc));
  cleanups.push(() => {
    copy.doc.destroy();
    project.doc.destroy();
  });
  return { project, copy, node: copy.nodes.get("12:1")! };
}

const malformed: [string, unknown][] = [
  ["fillStyleId", {}],
  ["componentPropertyDefinitions", [null]],
  ["componentPropertyReferences", [null]],
  ["librarySource", {}],
  ["exportSettings", [{ scale: 1, format: "invalid" }]],
  [
    "instanceOverrides",
    { self: [["fills", { defined: true, value: [null] }]], descendants: [] },
  ],
  ["fills", [null]],
  ["fills", [{ type: "SOLID", color: {}, opacity: 1, visible: true }]],
  [
    "fills",
    [
      {
        type: "SOLID",
        color: { r: 0, g: 0, b: 0, a: 1 },
        opacity: 1,
        visible: "yes",
      },
    ],
  ],
  [
    "strokes",
    [
      {
        type: "SOLID",
        color: { r: 0, g: 0, b: 0, a: 1 },
        opacity: 1,
        visible: true,
        weight: -1,
        align: "INSIDE",
      },
    ],
  ],
  ["effects", [1]],
  ["vectorNetwork", { vertices: null, segments: [], regions: [] }],
  [
    "vectorNetwork",
    {
      vertices: [{ x: 0, y: 0 }],
      segments: [
        {
          start: 0,
          end: 9,
          tangentStart: { x: 0, y: 0 },
          tangentEnd: { x: 0, y: 0 },
        },
      ],
      regions: [],
    },
  ],
  ["layoutMode", "INVALID"],
  ["styleRuns", [{ start: -1, length: 1, style: {} }]],
  ["gridTemplateColumns", [{ sizing: "INVALID", value: 1 }]],
  ["fontSize", -1],
  ["pluginData", [{ pluginId: "studio", key: "generation", value: {} }]],
];

describe("untrusted replica rendering fields", () => {
  it.each(malformed)(
    "refuses malformed %s before admission",
    (field, value) => {
      const { project, copy, node } = fixture();
      node.set(field, value);
      const before = Y.encodeStateAsUpdate(project.doc);
      const update = Y.encodeStateAsUpdate(
        copy.doc,
        Y.encodeStateVector(project.doc),
      );
      let candidate: ReturnType<typeof candidateUpdate> | undefined;
      try {
        expect(() => {
          candidate = candidateUpdate(project, update, true);
        }).toThrow(expect.objectContaining({ code: "invalid_arguments" }));
        expect(Y.encodeStateAsUpdate(project.doc)).toEqual(before);
      } finally {
        candidate?.doc.destroy();
      }
    },
  );

  it("admits copied default nodes and legitimate vector/paint shapes", () => {
    const { project, copy, node } = fixture();
    node.set("fills", [
      {
        type: "GRADIENT_LINEAR",
        color: { r: 0, g: 0, b: 0, a: 1 },
        opacity: 1,
        visible: true,
        gradientStops: [
          { position: 0, color: { r: 0, g: 0, b: 0, a: 1 } },
          { position: 1, color: { r: 1, g: 1, b: 1, a: 1 } },
        ],
        gradientTransform: { m00: 1, m01: 0, m02: 0, m10: 0, m11: 1, m12: 0 },
      },
    ]);
    node.set("vectorNetwork", {
      vertices: [
        { x: 0, y: 0 },
        { x: 1, y: 1 },
      ],
      segments: [
        {
          start: 0,
          end: 1,
          tangentStart: { x: 0, y: 0 },
          tangentEnd: { x: 0, y: 0 },
        },
      ],
      regions: [{ windingRule: "NONZERO", loops: [[0]] }],
    });
    node.set("instanceOverrides", {
      self: [
        ["name", { defined: false }],
        ["fills", { defined: true, value: true }],
        ["lineHeight", { defined: true, value: null }],
      ],
      descendants: [["12:8", [["text", { defined: true, value: "Nested" }]]]],
    });
    const update = Y.encodeStateAsUpdate(
      copy.doc,
      Y.encodeStateVector(project.doc),
    );
    const candidate = candidateUpdate(project, update, true);
    expect(candidate.nodes.get("12:1")!.get("fills")).toEqual(
      node.get("fills"),
    );
    candidate.doc.destroy();
  });
});
