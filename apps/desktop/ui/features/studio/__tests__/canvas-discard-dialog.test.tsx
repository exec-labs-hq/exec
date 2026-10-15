import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { CanvasDraftCloseDialog } from "../components/CanvasDiscardDialog.js";

let root: Root;
let host: HTMLDivElement;
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
async function render(request: { tabId: string; title: string; empty?: boolean } | null, onAnswer = vi.fn()) {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<CanvasDraftCloseDialog request={request && { empty: false, ...request }} onAnswer={onAnswer} />));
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
  expect(document.getElementById(dialog.getAttribute('aria-describedby')!)?.textContent).toContain('Save adds it to your project.');
  expect(dialog.textContent).toContain('"Landing" is not saved yet. Save adds it to your project.');
  expect(dialog.textContent).toContain('Keep as draft closes it and lets you reopen it later from Open canvas.');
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
