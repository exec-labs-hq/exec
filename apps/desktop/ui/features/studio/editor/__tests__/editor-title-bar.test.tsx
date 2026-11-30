import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { CanvasWorkspaceTab } from "../../../../entities/workspace-tab/model/types.js";
import type { StudioWorkspaceOwner } from "../../runtime/workspace-context.js";
import { createNameRequests } from "../../runtime/name-requests.js";
import type { Editor } from "@exec-studio/core/editor";
import { fakeStore } from "../../__tests__/brand-store.js";
import { EditorTitleBar } from "../components/EditorTitleBar.js";
import { tab as base, workspace } from "../../__tests__/support/chrome-fixture.js";

const tab: CanvasWorkspaceTab = { ...base, title: "Promo", surface: "editor" };
let root: Root; let host: HTMLDivElement;
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

const mount = (
  extra: Partial<StudioWorkspaceOwner>,
  current: CanvasWorkspaceTab = tab,
  canEdit = () => true,
  editable = canEdit(),
) => {
  const Provider = workspace({ session: null }, extra);
  const props = { tab: current, canEdit, editable, editor: fakeStore().store as unknown as Editor };
  return act(async () => root.render(<Provider><EditorTitleBar {...(props as Parameters<typeof EditorTitleBar>[0])} /></Provider>));
};
const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);

test("a saved video shows its name and a disabled saved mark, with no Save", async () => {
  await mount({});
  expect(host.textContent).toContain("Promo");
  expect(button("Save video")).toBeNull();
  expect(button("Video saved")!.disabled).toBe(true);
});

test("a view-only video says so instead of offering Save", async () => {
  await mount({}, { ...tab, draft: true, readOnly: true });
  expect(button("Save video")).toBeNull();
  expect(button("Video view only")).not.toBeNull();
});

test("an unsaved video offers Save, which publishes that tab and reports a failed save", async () => {
  const publishNamed = vi.fn(async () => "failed" as const);
  await mount({ publishNamed }, { ...tab, draft: true });
  await act(async () => button("Save video")!.click());
  expect(publishNamed).toHaveBeenCalledExactlyOnceWith(tab.id);
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(document.body.querySelector('[role="alert"]')?.textContent).toBe("This video could not be saved. Try again.");
});

test("a successful save leaves no message", async () => {
  const publishNamed = vi.fn(async () => "saved" as const);
  await mount({ publishNamed }, { ...tab, draft: true });
  await act(async () => button("Save video")!.click());
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(document.body.querySelector('[role="alert"]')).toBeNull();
});

test("the name is renamed in place: Enter commits a trimmed new title once", async () => {
  const renameTab = vi.fn(async () => {});
  await mount({ renameTab });
  await act(async () => host.querySelector<HTMLButtonElement>('button[title="Rename"]')!.click());
  const input = host.querySelector<HTMLInputElement>('input[aria-label="Video title"]')!;
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => { set.call(input, "  Launch  "); input.dispatchEvent(new Event("input", { bubbles: true })); });
  await act(async () => { input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
  expect(renameTab).toHaveBeenCalledExactlyOnceWith(tab.id, "Launch");
});

test("a video that cannot be edited does not start a rename", async () => {
  await mount({}, tab, () => false);
  await act(async () => host.querySelector<HTMLButtonElement>('button[title="Rename"]')!.click());
  expect(host.querySelector('input[aria-label="Video title"]')).toBeNull();
});

test("a save that needs a name opens the title with the hint, and the hint's dismissal clears the request", async () => {
  const nameRequests = createNameRequests();
  await mount({ nameRequests });
  await act(async () => nameRequests.raise(tab.id, { kind: "untitled" } as never));
  expect(host.querySelector('input[aria-label="Video title"]')).not.toBeNull();
  expect(host.textContent).toContain("Name it to save");
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Dismiss"]')!.click());
  expect(nameRequests.get(tab.id)).toBeNull();
});

test("a saved video opens its style box for its own folder; an unsaved or view-only one cannot", async () => {
  await mount({});
  expect(button("Video style")!.disabled).toBe(false);
  await act(async () => button("Video style")!.click());
  expect(document.body.textContent).toContain("Style");
  expect(document.body.querySelector("textarea")).not.toBeNull();
  await mount({}, { ...tab, draft: true });
  expect(button("Video style")!.disabled).toBe(true);
  await mount({}, { ...tab, readOnly: true });
  expect(button("Video style")!.disabled).toBe(true);
});

test("disables the Video style button when the video cannot be edited", async () => {
  await mount({}, tab, () => false, false);
  expect(button("Video style")!.disabled).toBe(true);
});
