import { PassThrough } from "node:stream";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { writeOutput } from "../src/output";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function blockedOutput() {
  const output = new PassThrough();
  vi.spyOn(output, "write").mockReturnValue(false);
  const existingError = vi.fn();
  output.on("error", existingError);
  return { output, existingError };
}

function expectReleased(output: PassThrough) {
  expect(vi.getTimerCount()).toBe(0);
  expect(output.listenerCount("drain")).toBe(0);
  expect(output.listenerCount("error")).toBe(1);
}

it("disposes each successful blocked write timer without retaining completed writes", async () => {
  const { output } = blockedOutput();
  for (let index = 0; index < 100; index++) {
    const pending = writeOutput(output, "frame\n");
    expect(vi.getTimerCount()).toBe(1);
    output.emit("drain");
    await pending;
    expectReleased(output);
  }
});

it("disposes blocked-write listeners and timeout after an output error", async () => {
  const { output, existingError } = blockedOutput();
  const failed = expect(writeOutput(output, "frame\n")).rejects.toThrow(
    "broken",
  );
  output.emit("error", new Error("broken"));
  await failed;
  expectReleased(output);
  expect(existingError).toHaveBeenCalledOnce();
});

it("disposes blocked-write listeners after the bounded timeout", async () => {
  const { output } = blockedOutput();
  const failed = expect(writeOutput(output, "frame\n")).rejects.toThrow(
    "Canvas output timed out",
  );
  await vi.advanceTimersByTimeAsync(5000);
  await failed;
  expectReleased(output);
});

it("does not allocate wait resources for a write accepted immediately", async () => {
  const { output } = blockedOutput();
  vi.mocked(output.write).mockReturnValue(true);
  await writeOutput(output, "frame\n");
  expectReleased(output);
});

it("preserves a synchronous output failure without allocating wait resources", async () => {
  const { output } = blockedOutput();
  vi.mocked(output.write).mockImplementation(() => {
    throw new Error("broken");
  });
  await expect(writeOutput(output, "frame\n")).rejects.toThrow("broken");
  expectReleased(output);
});
