import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { CanvasDraftCloseDialog } from "../components/CanvasDiscardDialog.js";

let root: Root;
let host: HTMLDivElement;
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
async function render(request: { tabId: string; title: string; empty?: boolean; noun?: 'video' | 'canvas' } | null, onAnswer = vi.fn()) {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<CanvasDraftCloseDialog request={request && { empty: false, noun: 'canvas', ...request }} onAnswer={onAnswer} />));
  return onAnswer;
}
const button = (label: string) => [...document.querySelectorAll("button")].find(b => b.textContent === label)!;
const press = (label: string) => act(async () => button(label).click());

test("it is closed until a canvas is being closed", async () => {
  await render(null);
  expect(document.querySelector('dialog[open]')).toBeNull();
});

test("it names the canvas and explains Save and Keep as draft", async () => {
  await render({ tabId: "t", title: "Landing" });
  const dialog = document.querySelector<HTMLDialogElement>('[role="alertdialog"]')!;
  expect(document.getElementById(dialog.getAttribute('aria-labelledby')!)?.textContent).toBe('Save this canvas?');
  expect(document.getElementById(dialog.getAttribute('aria-describedby')!)?.textContent).toContain('Save keeps it in your saved work.');
  expect(dialog.textContent).toContain('"Landing" is not saved yet. Save keeps it in your saved work.');
  expect(dialog.textContent).toContain('Keep as draft closes it so you can reopen it later.');
  expect(button('Close')).toBeUndefined();
});

test("an empty canvas offers only Cancel and Close, because there is nothing to keep", async () => {
  const onAnswer = await render({ tabId: "t", title: "Landing", empty: true });
  const dialog = document.querySelector<HTMLDialogElement>('dialog[open]')!;
  expect(dialog.textContent).toContain('Close this canvas?');
  expect(dialog.textContent).toContain('"Landing" is empty, so nothing will be kept.');
  expect(button('Save')).toBeUndefined();
  expect(button('Keep as draft')).toBeUndefined();
  await press('Close');
  expect(onAnswer).toHaveBeenCalledExactlyOnceWith('discard');
});

test.each(['save', 'keep', 'cancel'] as const)("the %s button answers that exact choice", async (choice) => {
  const onAnswer = await render({ tabId: "t", title: "Landing" });
  await press(choice === 'keep' ? 'Keep as draft' : choice[0]!.toUpperCase() + choice.slice(1));
  expect(onAnswer).toHaveBeenCalledExactlyOnceWith(choice);
});

test("Cancel is the safe initial focus, and native Escape cancels without saving", async () => {
  const onAnswer = await render({ tabId: "t", title: "Landing" });
  expect(button('Cancel').hasAttribute('data-autofocus')).toBe(true);
  expect(document.activeElement).toBe(button('Cancel'));
  const dialog = document.querySelector<HTMLDialogElement>('dialog')!;
  await act(async () => dialog.dispatchEvent(new Event('cancel', { cancelable: true })));
  expect(onAnswer).toHaveBeenCalledExactlyOnceWith('cancel');
});

test("closing restores focus to the original trigger", async () => {
  const trigger = document.createElement('button');
  document.body.append(trigger);
  trigger.focus();
  try {
    const onAnswer = await render({ tabId: 't', title: 'Landing' });
    expect(document.activeElement).toBe(button('Cancel'));
    await act(async () => root.render(<CanvasDraftCloseDialog request={null} onAnswer={onAnswer} />));
    expect(document.activeElement).toBe(trigger);
    expect(onAnswer).not.toHaveBeenCalled();
  } finally { trigger.remove(); }
});

test("a video from the editor is asked about as a video, never as a canvas", async () => {
  await render({ tabId: "t", title: "Launch", noun: "video" });
  expect(document.querySelector('[role="alertdialog"] h2')?.textContent).toBe('Save this video?');
  await act(async () => root.render(<CanvasDraftCloseDialog request={{ tabId: "t", title: "Launch", empty: true, noun: "video" }} onAnswer={vi.fn()} />));
  expect(document.querySelector('[role="alertdialog"] h2')?.textContent).toBe('Close this video?');
  expect(document.body.textContent).not.toContain('canvas');
});

test("deleting a non-empty video or canvas draft requires explicit confirmation and preserves Cancel and Keep as draft", async () => {
  const onAnswer = await render({ tabId: "t", title: "Launch", noun: "video" });
  await press("Delete draft");
  expect(onAnswer).not.toHaveBeenCalled();
  expect(document.querySelector('[role="alertdialog"] h2')?.textContent).toBe("Delete this video draft?");
  expect(document.body.textContent).toContain('"Launch" has unsaved work.');
  expect(document.body.textContent).not.toContain("canvas");
  await press("Cancel");
  expect(onAnswer).not.toHaveBeenCalled();
  expect(document.querySelector('[role="alertdialog"] h2')?.textContent).toBe("Save this video?");
  expect(button("Save")).toBeDefined();
  expect(button("Keep as draft")).toBeDefined();
  await press("Delete draft");
  await press("Delete draft");
  expect(onAnswer).toHaveBeenCalledExactlyOnceWith("discard");
});
