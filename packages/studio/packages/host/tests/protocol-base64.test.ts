import { expect, it } from "vitest";
import { parseArgs } from "../src/protocol";

const open = (stateVector: string) =>
  parseArgs("project.open", {
    projectDir: "/fixture/design/canvas",
    wiringDir: "/fixture/cache",
    blobDir: "/fixture/blobs",
    clientId: "client-test",
    actor: "person:test",
    stateVector,
  });

it("admits a valid UUID-exchange-sized sync update without overflowing validation", () => {
  const update = Buffer.alloc(3_600_000, 97).toString("base64");
  expect(update.length).toBe(4_800_000);
  expect(
    parseArgs("sync.push", {
      projectId: "cp_test",
      clientId: "client-test",
      update,
      origin: { actor: "person:test", label: "Large fixture" },
    }).update,
  ).toBe(update);
});

it.each(["", "TQ==", "TWE=", "TWFu", "TWFuTWFu", "++++", "////"])(
  "preserves valid base64 alphabet and padding: %s",
  (value) => expect(open(value).stateVector).toBe(value),
);

it.each(["A", "AA", "AAA", "AAAAA", "AA=A", "=AAA", "A===", "====", "AAAA=", "AAAA==", "AA-_", "AA A", "AA\nA", "AAA\n", "AAA\r", "AAA\u2028", "AAA\u2029"])(
  "refuses invalid alphabet, interior/excess padding or length: %j",
  (value) => expect(() => open(value)).toThrow("Canvas arguments are invalid."),
);

it("preserves the exact 180 MiB encoded-length ceiling", () => {
  const maximum = "A".repeat(180 * 1024 * 1024);
  expect(open(maximum).stateVector).toBe(maximum);
  expect(() => open(maximum + "AAAA")).toThrow("Canvas arguments are invalid.");
});

it("keeps every sync payload within its own ceiling", () => {
  const value = "A".repeat(180 * 1024 * 1024 + 4);
  const base = { projectId: "cp_test", clientId: "client-test" };
  for (const op of ["project.edit", "undo.person", "redo.person"]) {
    const args = {
      ...base,
      ...(op === "project.edit" ? { edit: { kind: "title", title: "New name" } } : {}),
    };
    expect(() => parseArgs(op, { ...args, stateVector: "TQ==" })).not.toThrow();
    expect(() => parseArgs(op, { ...args, stateVector: value })).toThrow("Canvas arguments are invalid.");
  }
  const sync = { ...base, origin: { actor: "person:test", label: "Sync" } };
  expect(() => parseArgs("sync.push", { ...sync, update: "TQ==" })).not.toThrow();
  expect(() => parseArgs("sync.push", { ...sync, update: value })).toThrow("Canvas arguments are invalid.");
  const clipboard = { ...base, actor: "person:test", update: "TQ==", nodeIds: ["1:1"] };
  expect(() => parseArgs("clipboard.commit", clipboard)).not.toThrow();
  for (const field of ["stateVector", "update"]) {
    expect(() => parseArgs("clipboard.commit", {
      ...clipboard, [field]: value,
    })).toThrow("Canvas arguments are invalid.");
  }
});

it("admits a full 256 MiB fig import but refuses an extra decoded byte", () => {
  const encodedLength = Math.ceil((256 * 1024 * 1024) / 3) * 4;
  const prefix = "A".repeat(encodedLength - 4);
  const fig = prefix + "AA==";
  expect(parseArgs("import.fig", { projectId: "cp_test", fig }).fig).toBe(fig);
  expect(() => parseArgs("import.fig", {
    projectId: "cp_test", fig: prefix + "AAA=",
  })).toThrow("Canvas arguments are invalid.");
});
