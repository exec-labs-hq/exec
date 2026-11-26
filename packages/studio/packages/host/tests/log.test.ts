import { afterEach, describe, expect, it, vi } from "vitest";
import { flushStderr, logError, logWarn } from "#host/log";

describe("host log", () => {
  afterEach(() => vi.restoreAllMocks());

  it("writes one marked JSON line with only level, component, and message", () => {
    const write = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    logWarn("canvas-copy", "Canvas copy preview could not save.");
    logError("canvas-host", "Canvas host output failed.");
    const lines = write.mock.calls.map(([text]) => String(text));
    expect(lines).toEqual([
      'EXEC_LOG {"level":"warn","component":"canvas-copy","message":"Canvas copy preview could not save."}\n',
      'EXEC_LOG {"level":"error","component":"canvas-host","message":"Canvas host output failed."}\n',
    ]);
  });

  it("resolves logError and flushStderr only after the stderr write callback fires", async () => {
    const callbacks: Array<() => void> = [];
    vi.spyOn(process.stderr, "write").mockImplementation(((_chunk: unknown, cb?: unknown) => {
      if (typeof cb === "function") callbacks.push(cb as () => void);
      return true;
    }) as typeof process.stderr.write);

    let settled = false;
    const pending = logError("canvas-host", "Canvas host output failed.").then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(callbacks).toHaveLength(1);
    callbacks[0]!();
    await pending;
    expect(settled).toBe(true);

    let flushed = false;
    const flushing = flushStderr().then(() => {
      flushed = true;
    });
    await Promise.resolve();
    expect(flushed).toBe(false);
    callbacks[1]!();
    await flushing;
    expect(flushed).toBe(true);
  });
});
