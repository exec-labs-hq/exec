import { act } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { CanvasTitle } from "../components/chrome/CanvasTitle.js";
import type { CanvasChromeProps } from "../model/chrome.js";
import { createChromeFixture, fakeSession, renderLive, setValue, tab, workspace, type ChromeFixture } from "./support/chrome-fixture.js";

vi.mock("../../../platform/tauri/events.js", () => ({ on: vi.fn(async () => () => {}) }));
class FakeResize { observe() {} unobserve() {} disconnect() {} }
vi.stubGlobal("ResizeObserver", FakeResize);

let fixture: ChromeFixture | undefined;
afterEach(async () => { await fixture?.dispose(); fixture = undefined; });

/**
 * Pressing Save while the title is being edited used to blur the input on mousedown. That swapped the input for the
 * Rename button, the bar reflowed, and on Linux WebKit the release landed on "Canvas actions" (30 of 30 runs), so
 * Save never happened. The press must keep the input where it is, and the click must commit the name then save.
 */
test("Save keeps the title input on mousedown, then commits the typed name before saving", async () => {
  fixture = createChromeFixture();
  const calls: string[] = [];
  const { session } = fakeSession();
  const Provider = workspace({ session }, {
    renameTab: vi.fn(async (_id: string, title: string) => { calls.push(`rename:${title}`); }),
    publishNamed: vi.fn(async () => { calls.push("save"); return "saved" as const; }),
  });
  const props = { tab: { ...tab, draft: true, title: "Untitled canvas" }, view: fixture.view, onClose: vi.fn(), onSettle: vi.fn(async () => {}),
    panels: { left: false, right: false }, onTogglePanel: vi.fn() } as unknown as CanvasChromeProps;
  await renderLive(fixture, <Provider><CanvasTitle {...props} /></Provider>);

  const q = <T extends HTMLElement>(sel: string) => fixture!.container.querySelector<T>(sel)!;
  await act(async () => q<HTMLButtonElement>('button[title="Rename"], button[aria-label="Rename"]').click());
  const input = q<HTMLInputElement>('input[aria-label="Canvas title"]');
  await setValue(input, "Marketing Landing Page");

  const save = q<HTMLButtonElement>('button[aria-label="Save canvas"]');
  const press = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
  await act(async () => { save.dispatchEvent(press); });
  expect(press.defaultPrevented).toBe(true);
  expect(fixture.container.querySelector('input[aria-label="Canvas title"]')).not.toBeNull();

  await act(async () => save.click());
  expect(calls).toEqual(["rename:Marketing Landing Page", "save"]);
});
