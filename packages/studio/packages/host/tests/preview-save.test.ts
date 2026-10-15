import { expect, it, vi } from "vitest";
import * as tools from "@exec-studio/tools";
import { hostFixture } from "./fixtures";

// Node imports retain their original functions; route only the debounce timer
// through the fake clock while retaining the real interval cleanup functions.
vi.mock("node:timers", async (original) => ({
  ...(await original<typeof import("node:timers")>()),
  setTimeout: (callback: () => void, delay: number) =>
    globalThis.setTimeout(callback, delay),
  clearTimeout: (timer: ReturnType<typeof globalThis.setTimeout>) =>
    globalThis.clearTimeout(timer),
}));

it("schedules a debounced first-page preview after durable saves", async () => {
  const fixture = await hostFixture();
  fixture.session.autosave.paused = true;
  const render = vi.spyOn(tools, "screenshot").mockResolvedValue({
    png: "AQ==",
    width: 1,
    height: 1,
  });
  vi.useFakeTimers();
  try {
    await fixture.session.save();
    await fixture.session.save();
    expect(render).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(499);
    expect(render).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(render).toHaveBeenCalledTimes(1);
    expect(render.mock.calls[0][1]).toEqual({
      pageId: fixture.session.project.pages.get(0),
      maxSide: 1200,
    });
  } finally {
    await fixture.session.dispose();
    fixture.runtime.projects.sessions.delete(fixture.projectId);
    vi.useRealTimers();
    render.mockRestore();
  }
});

it("coalesces saves and explicit previews, then drains an active render on close", async () => {
  const fixture = await hostFixture();
  fixture.session.autosave.paused = true;
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const render = vi.spyOn(tools, "screenshot").mockImplementation(async () => {
    await blocked;
    return { png: "AQ==", width: 1, height: 1 };
  });
  vi.useFakeTimers();
  let disposing: Promise<void> | undefined;
  try {
    await fixture.session.save();
    await vi.advanceTimersByTimeAsync(500);
    expect(render).toHaveBeenCalledTimes(1);
    for (let index = 0; index < 5; index++) await fixture.session.save();
    await vi.advanceTimersByTimeAsync(500);
    const explicit = fixture.call("preview.render");
    await Promise.resolve();
    expect(render).toHaveBeenCalledTimes(1);
    let disposed = false;
    disposing = fixture.session.dispose().then(() => {
      disposed = true;
    });
    await Promise.resolve();
    expect(disposed).toBe(false);
    release();
    await explicit;
    await disposing;
    expect(render).toHaveBeenCalledTimes(1);
    expect(fixture.session.project.doc.isDestroyed).toBe(true);
  } finally {
    release();
    await disposing;
    fixture.runtime.projects.sessions.delete(fixture.projectId);
    vi.useRealTimers();
    render.mockRestore();
  }
});

it("keeps a successful durable save when thumbnail rendering fails", async () => {
  const fixture = await hostFixture();
  fixture.session.autosave.paused = true;
  const render = vi
    .spyOn(tools, "screenshot")
    .mockRejectedValue(new Error("Renderer unavailable"));
  const diagnostics = vi
    .spyOn(console, "error")
    .mockImplementation(() => undefined);
  vi.useFakeTimers();
  try {
    await expect(fixture.session.save()).resolves.toBeUndefined();
    await vi.advanceTimersByTimeAsync(500);
    expect(diagnostics).toHaveBeenCalledWith(
      "Canvas preview could not refresh.",
    );
    expect(
      fixture.events.filter((event) => event.name === "project.saved"),
    ).toHaveLength(1);
    expect(
      fixture.events.some((event) => event.name === "project.saveFailed"),
    ).toBe(false);
  } finally {
    await fixture.session.dispose();
    fixture.runtime.projects.sessions.delete(fixture.projectId);
    vi.useRealTimers();
    diagnostics.mockRestore();
    render.mockRestore();
  }
});
