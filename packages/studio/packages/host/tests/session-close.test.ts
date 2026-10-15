import { expect, it, vi } from "vitest";
import { Autosave } from "../src/autosave";
import { PreviewJob } from "../src/preview-job";
import { CoalescedWriter } from "../src/coalesced-writer";
import { closeSession } from "../src/session-close";

it("releases resources even when an active preview fails during teardown", async () => {
  const autosave = new Autosave(async () => undefined, () => undefined);
  const preview = new PreviewJob(async () => undefined);
  const failure = new Error("Preview failed");
  vi.spyOn(preview, "close").mockRejectedValue(failure);
  const destroy = vi.fn();
  await expect(closeSession({ autosave, preview, destroy,
    settleText: async () => undefined, settleCache: async () => undefined,
    cache: async () => undefined,
  }, true)).rejects.toBe(failure);
  expect(autosave.paused).toBe(true);
  expect(destroy).toHaveBeenCalledOnce();
});

it("waits for an existing cache writer without requesting another write", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const write = vi.fn(() => gate);
  const writer = new CoalescedWriter(write);
  const active = writer.request();
  const settle = vi.fn(() => writer.settle());
  const destroy = vi.fn();
  const close = closeSession({
    autosave: new Autosave(async () => undefined, () => undefined),
    preview: new PreviewJob(async () => undefined),
    settleText: async () => undefined, settleCache: settle,
    cache: vi.fn(async () => undefined), destroy,
  }, true);
  await vi.waitFor(() => expect(settle).toHaveBeenCalledOnce());
  expect(destroy).not.toHaveBeenCalled();
  release();
  await Promise.all([active, close]);
  expect(write).toHaveBeenCalledOnce();
  expect(destroy).toHaveBeenCalledOnce();
});
