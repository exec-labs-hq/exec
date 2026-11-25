import { expect, test, vi } from "vitest";
import { createDraftClosePrompt } from "../runtime/workspace-discard.js";

const request = { tabId: "tab-1", title: "Untitled canvas", empty: false, noun: "canvas" as const };

test.each(['save', 'keep', 'cancel'] as const)("asking publishes the request, and %s settles it exactly once", async (choice) => {
  const notify = vi.fn();
  const prompt = createDraftClosePrompt(notify);
  expect(prompt.request).toBeNull();
  const answer = prompt.ask(request);
  expect(prompt.request).toEqual(request);
  expect(notify).toHaveBeenCalledTimes(1);
  prompt.answer(choice);
  prompt.answer('cancel');
  expect(await answer).toBe(choice);
  expect(prompt.request).toBeNull();
  expect(notify).toHaveBeenCalledTimes(2);
});

test("only one question is open at a time, and a second one is refused without disturbing the first", async () => {
  const prompt = createDraftClosePrompt(vi.fn());
  const first = prompt.ask(request);
  expect(await prompt.ask({ tabId: "tab-2", title: "Other", empty: false, noun: "canvas" })).toBe('cancel');
  expect(prompt.request).toEqual(request);
  prompt.answer('keep');
  expect(await first).toBe('keep');
});

test("answering with nothing open does nothing", () => {
  const notify = vi.fn();
  createDraftClosePrompt(notify).answer('save');
  expect(notify).not.toHaveBeenCalled();
});
