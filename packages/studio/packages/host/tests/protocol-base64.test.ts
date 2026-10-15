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
