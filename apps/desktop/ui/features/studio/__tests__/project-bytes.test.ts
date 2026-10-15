import { expect, test, vi } from "vitest";
import { encode, decode } from "../runtime/project-bytes.js";

// Exercise the library's actual browser implementation under happy-dom.
vi.mock("lib0/environment", async (importOriginal) => ({
  ...(await importOriginal<typeof import("lib0/environment")>()),
  isNode: false,
  isBrowser: true,
}));

test.each([0, 7])(
  "2 MiB updates round trip exactly with byte offset %i",
  (offset) => {
    const backing = new Uint8Array(2 * 1024 * 1024 + offset + 11);
    for (let index = 0; index < backing.length; index++)
      backing[index] = index % 251;
    const bytes = backing.subarray(offset, offset + 2 * 1024 * 1024);
    const expected = Buffer.from(bytes).toString("base64");
    expect(encode(bytes)).toBe(expected);
    // Buffer.equals compares natively; a 2 MiB element-wise toEqual alone took about five seconds.
    expect(Buffer.from(decode(expected)).equals(Buffer.from(bytes))).toBe(true);
  },
);

test("a small sliced update excludes bytes before and after its view", () => {
  const bytes = new Uint8Array([111, 0, 1, 255, 222]).subarray(1, 4);
  expect(encode(bytes)).toBe("AAH/");
  expect(decode(encode(bytes))).toEqual(bytes);
});
