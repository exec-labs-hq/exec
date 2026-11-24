import { act } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { createNameRequests } from "../runtime/name-requests.js";
import { CanvasChrome } from "../components/chrome/CanvasChrome.js";
import type { CanvasChromeProps, CanvasPanelsState } from "../model/chrome.js";
import { createChromeFixture, fakeSession, renderLive, tab, workspace, type ChromeFixture } from "./support/chrome-fixture.js";

let fixture: ChromeFixture;
afterEach(async () => fixture?.dispose());

vi.mock("../../../platform/tauri/events.js", () => ({ on: vi.fn(async () => () => {}) }));
const importFig = vi.hoisted(() => vi.fn());
vi.mock("../api/files.js", async (original) => ({ ...(await original<typeof import("../api/files.js")>()), importFig }));
class FakeResize { observe() {} unobserve() {} disconnect() {} }
vi.stubGlobal("ResizeObserver", FakeResize);

const HIDDEN: CanvasPanelsState = { left: false, inspector: false, focus: "inspector" };
const OPEN: CanvasPanelsState = { left: true, inspector: true, focus: "inspector" };

async function mount(props: Partial<CanvasChromeProps> = {}, owner: Parameters<typeof workspace>[1] = {}) {
  const current = { session: fakeSession().session };
  const Provider = workspace(current, owner);
  await renderLive(fixture, (
    <Provider>
      <CanvasChrome tab={tab} view={fixture.view} input={null} bottomInset={0} hidden={false} showRulers={false} presetsOpen={false}
        contextMenu={null} onDismissContextMenu={() => {}} panels={HIDDEN} onTogglePanel={() => {}} onToggleChrome={() => {}}
        onToggleRulers={() => {}} onOpenPresets={() => {}} onDismissPresets={() => {}} onCreatePreset={() => {}}
        onImport={async () => {}} onCopySelection={async () => {}} onPasteAt={async () => {}} onSettle={async () => {}}
        onClose={() => {}} onObstaclesChange={() => {}} {...props} />
    </Provider>
  ));
}
const has = (label: string) => fixture.container.querySelector(`[aria-label="${label}"]`) !== null;

test("a new canvas hides the Layers panel and the Inspector until the person asks for them", async () => {
  fixture = createChromeFixture();
  await mount();
  for (const label of ["Canvas actions", "Canvas tools"]) expect(has(label), label).toBe(true);
  for (const label of ["Layers", "Canvas inspector"]) expect(has(label), label).toBe(false);
  expect(has("Export")).toBe(false);
  expect(pressed("Layers panel")).toBe("false");
  expect(pressed("Inspector panel")).toBe("false");
});

const pressed = (label: string) => fixture.container.querySelector(`button[aria-label="${label}"]`)?.getAttribute("aria-pressed");

test("each toggle button reports the preference and asks the owner to flip that panel", async () => {
  fixture = createChromeFixture();
  const onTogglePanel = vi.fn();
  await mount({ onTogglePanel, panels: { left: true, inspector: false, focus: "left" } });
  expect(pressed("Layers panel")).toBe("true");
  expect(pressed("Inspector panel")).toBe("false");
  for (const [label, panel] of [["Layers panel", "left"], ["Inspector panel", "inspector"]] as const) {
    await act(async () => fixture.container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!.click());
    expect(onTogglePanel).toHaveBeenLastCalledWith(panel);
  }
  expect(has("Layers")).toBe(true);
  expect(has("Canvas inspector")).toBe(false);
});

test("narrow panes show only the most recently opened panel and tiny panes show none", async () => {
  fixture = createChromeFixture();
  const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect");
  try {
    rect.mockReturnValue({ width: 600, height: 400, left: 0, top: 0, right: 600, bottom: 400, x: 0, y: 0, toJSON: () => ({}) });
    await mount({ panels: { left: true, inspector: true, focus: "left" } });
    expect([has("Layers"), has("Canvas inspector")]).toEqual([true, false]);
    await mount({ panels: { left: true, inspector: true, focus: "inspector" } });
    expect([has("Layers"), has("Canvas inspector")]).toEqual([false, true]);
    rect.mockReturnValue({ width: 400, height: 400, left: 0, top: 0, right: 400, bottom: 400, x: 0, y: 0, toJSON: () => ({}) });
    await mount({ panels: OPEN });
    expect([has("Layers"), has("Canvas inspector")]).toEqual([false, false]);
    expect(pressed("Inspector panel")).toBe("true");
  } finally { rect.mockRestore(); }
});

test("a ready canvas with both panels open shows title, layers, toolbar, zoom and inspector", async () => {
  fixture = createChromeFixture();
  await mount({ panels: OPEN });
  for (const label of ["Canvas actions", "Canvas tools", "Layers", "Canvas inspector"]) expect(has(label), label).toBe(true);
  expect(has("Export")).toBe(false);
});

test("hidden chrome renders no panel or toolbar", async () => {
  fixture = createChromeFixture();
  await mount({ hidden: true, panels: OPEN });
  for (const label of ["Canvas actions", "Canvas tools", "Layers", "Canvas inspector"]) expect(has(label), label).toBe(false);
});

test("a new canvas shows the empty-state card without a preset picker", async () => {
  fixture = createChromeFixture();
  await mount();
  expect(fixture.container.textContent).toContain("Start creating");
  expect(fixture.container.querySelector('[aria-label="Empty canvas"]')).not.toBeNull();
  expect(fixture.container.textContent).toContain("Draw on the canvas or describe your idea in chat.");
  expect(fixture.container.querySelector("kbd")?.textContent).toBe("D");
  expect(fixture.container.textContent).not.toContain("preset");
});

test("a save failure is announced with fixed copy", async () => {
  fixture = createChromeFixture();
  fixture.view = { ...fixture.view, saveError: "raw failure" } as never;
  await mount();
  expect(fixture.container.querySelector('[role="alert"]')).toBeNull();
  const alert = document.body.querySelector('[role="alert"]')!;
  expect(alert.textContent).toBe("This canvas could not be saved. Try again.");
});

test("the Layers toggle sits in the title bar with the name and actions, apart from the Inspector toggle", async () => {
  fixture = createChromeFixture();
  await mount();
  const bar = fixture.container.querySelector('button[aria-label="Layers panel"]')!.parentElement!;
  expect(bar.querySelector('[aria-label="Canvas actions"]')).not.toBeNull();
  expect(bar.textContent).toContain(tab.title);
  expect(bar.querySelector('[aria-label="Inspector panel"]')).toBeNull();
});

test("the left panel lists layers only, because every canvas is its own document", async () => {
  fixture = createChromeFixture();
  await mount({ panels: OPEN });
  expect(has("Layers")).toBe(true);
  expect(fixture.container.textContent).not.toMatch(/\bpages?\b/i);
});

test("the inspector is design only, names the selection in sentence case and scrolls inside a clipped card", async () => {
  fixture = createChromeFixture();
  const node = fixture.editor.graph.createNode("RECTANGLE", fixture.editor.state.currentPageId, { name: "Hero card" });
  fixture.editor.select([node.id]);
  await mount({ panels: OPEN });
  const inspector = fixture.container.querySelector<HTMLElement>('[aria-label="Canvas inspector"]')!;
  expect(inspector.textContent).not.toMatch(/\bCode\b/);
  expect(inspector.textContent).toContain("Rectangle");
  expect(inspector.textContent).not.toContain("RECTANGLE");
  const titles = [...inspector.querySelectorAll("h3")];
  expect(titles.length).toBeGreaterThan(0);
  for (const title of titles) {
    expect(title.textContent).not.toBe(title.textContent!.toUpperCase());
    expect(title.className).not.toContain("type-hint");
  }
  // The rounded card clips; only the body below the header scrolls, so scrolling never squares the corners.
  expect(inspector.className).toContain("overflow-hidden");
  expect(inspector.className).not.toContain("overflow-auto");
  const body = inspector.querySelector(".overflow-y-auto")!;
  expect(body).not.toBeNull();
  // Export is the pinned footer, so its primary button never scrolls out of reach.
  expect(inspector.querySelector('[aria-label="Export format"]')).not.toBeNull();
  expect(body.querySelector('[aria-label="Export format"]')).toBeNull();
});

test("the armed tool keeps its highlight, because no hover colour competes with it", async () => {
  fixture = createChromeFixture();
  await mount();
  await act(async () => fixture.editor.setTool("FRAME"));
  const armed = fixture.container.querySelector<HTMLElement>('button[aria-label="Frame (F)"]')!;
  expect(armed.getAttribute("aria-pressed")).toBe("true");
  expect(armed.className).toContain("bg-canvas-selection");
  expect(armed.className).not.toContain("interactive-surface");
});

const draftTab = { ...tab, draft: true } as typeof tab;
const saveButton = () => [...fixture.container.querySelectorAll("button")].find((item) => item.getAttribute("aria-label") === "Save canvas");

test("an unsaved canvas shows a Save icon button that saves it, and a saved canvas shows a disabled Saved check", async () => {
  fixture = createChromeFixture();
  const publishNamed = vi.fn(async () => 'saved' as const);
  await mount({ tab: draftTab }, { publishNamed });
  const button = saveButton()!;
  expect(button).toBeDefined();
  expect(button.className).not.toContain("bg-primary");
  expect(button.closest("[aria-label=\"Layers panel\"]")).toBeNull();
  await act(async () => button.click());
  expect(publishNamed).toHaveBeenCalledExactlyOnceWith("tab-1");
  await fixture.dispose();

  fixture = createChromeFixture();
  await mount({ tab }, { publishNamed });
  expect(saveButton()).toBeUndefined();
  const saved = [...fixture.container.querySelectorAll("button")].find((item) => item.getAttribute("aria-label") === "Canvas saved")!;
  expect(saved.disabled).toBe(true);
  await act(async () => saved.click());
  expect(publishNamed).toHaveBeenCalledTimes(1);
});

test("renaming an unsaved canvas only renames it - it never saves the canvas", async () => {
  fixture = createChromeFixture();
  const publishNamed = vi.fn(async () => 'saved' as const);
  const publishDraft = vi.fn(async () => true);
  const renameTab = vi.fn(async () => {});
  await mount({ tab: draftTab }, { publishNamed, publishDraft, renameTab });
  await act(async () => fixture.container.querySelector<HTMLButtonElement>('button[aria-label="Rename"], button:not([aria-label])')!.click());
  const input = fixture.container.querySelector<HTMLInputElement>('input[aria-label="Canvas title"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Moodboard");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => { input.blur(); });
  expect(renameTab).toHaveBeenCalledExactlyOnceWith("tab-1", "Moodboard");
  expect(publishNamed).not.toHaveBeenCalled();
  expect(publishDraft).not.toHaveBeenCalled();
  expect(saveButton()).toBeDefined();
});

test("while a canvas is unsaved its folder actions are disabled, and they work once it is saved", async () => {
  const rows = () => [...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
  const state = async (candidate: typeof tab) => {
    fixture = createChromeFixture();
    await mount({ tab: candidate }, { publishNamed: vi.fn(async () => 'saved' as const) });
    await act(async () => fixture.container.querySelector<HTMLButtonElement>('[aria-label="Canvas actions"]')!.click());
    const disabled = (label: string) => rows().find((row) => row.textContent === label)?.getAttribute("aria-disabled") === "true" || rows().find((row) => row.textContent === label)?.hasAttribute("disabled");
    const result = ["Duplicate canvas", "Show in Finder", "Copy path"].map((label) => Boolean(disabled(label)));
    await fixture.dispose();
    return result;
  };
  expect(await state(draftTab)).toEqual([true, true, true]);
  expect(await state(tab)).toEqual([false, false, false]);
});

test("the Canvas actions button opens its menu and the same button closes it again", async () => {
  fixture = createChromeFixture();
  await mount();
  const trigger = () => fixture.container.querySelector<HTMLButtonElement>('button[aria-label="Canvas actions"]')!;
  const menuOpen = () => document.body.querySelector('[role="menu"]') !== null;
  expect([trigger().getAttribute("aria-expanded"), menuOpen()]).toEqual(["false", false]);
  await act(async () => trigger().click());
  expect([trigger().getAttribute("aria-expanded"), menuOpen()]).toEqual(["true", true]);
  await act(async () => trigger().click());
  expect([trigger().getAttribute("aria-expanded"), menuOpen()]).toEqual(["false", false]);
});

test("the title, Inspector and zoom bars are one compact row: a 32 px bar holding 28 px controls", async () => {
  fixture = createChromeFixture();
  await mount();
  const control = (label: string) => fixture.container.querySelector<HTMLElement>(`button[aria-label="${label}"]`)!;
  for (const label of ["Layers panel", "Inspector panel"]) {
    expect(control(label).className, label).toContain("size-7");
    expect(control(label).parentElement!.closest("[class*='rounded-card']")!.className, label).toContain("h-8");
  }
  expect(control("Canvas zoom").className).toContain("h-7");
  expect(control("Canvas zoom").parentElement!.className).toContain("h-8");
});

test("the bottom toolbar keeps the larger 40 px bar with 32 px tools", async () => {
  fixture = createChromeFixture();
  await mount();
  const tool = fixture.container.querySelector<HTMLElement>('button[aria-label="Select (V)"]')!;
  expect(tool.className).toContain("size-8");
  expect(tool.closest("[role='toolbar']")!.className).toContain("h-10");
});

test("the empty draft card offers a primary Open Canvas action", async () => {
  fixture = createChromeFixture();
  const onOpenCanvas = vi.fn(async () => "saved-tab");
  await mount({ tab: draftTab, ...{ onOpenCanvas } });
  const button = [...fixture.container.querySelectorAll("button")].find((item) => item.textContent === "Open Canvas");
  expect(button).toBeDefined();
  expect(button!.className).toContain("bg-primary");
  expect(onOpenCanvas).not.toHaveBeenCalled();
});

test("the open-in-new-window button appears only when the owner offers it, and asks for it", async () => {
  fixture = createChromeFixture();
  await mount();
  expect(has("Open in new window")).toBe(false);
  const onOpenWindow = vi.fn();
  await mount({ onOpenWindow });
  await act(async () => fixture.container.querySelector<HTMLButtonElement>('button[aria-label="Open in new window"]')!.click());
  expect(onOpenWindow).toHaveBeenCalledTimes(1);
});

test("a save that needs a name selects the title and hints; a taken name offers the next free one", async () => {
  fixture = createChromeFixture();
  const nameRequests = createNameRequests();
  await mount({ tab: draftTab }, { nameRequests });
  await act(async () => nameRequests.raise(draftTab.id, { kind: "taken", suggestion: `${draftTab.title} 2` }));
  const input = fixture.container.querySelector<HTMLInputElement>('input[aria-label="Canvas title"]');
  expect(input).not.toBeNull();
  expect(input!.className).toContain("ring-1");
  expect(fixture.container.textContent).toContain("is taken");
  expect(fixture.container.textContent).toContain(`Use "${draftTab.title} 2"`);
  await act(async () => fixture.container.querySelector<HTMLButtonElement>('button[aria-label="Dismiss"]')!.click());
  expect(fixture.container.textContent).not.toContain("is taken");
});

const openMenu = () => act(async () => fixture.container.querySelector<HTMLButtonElement>('button[aria-label="Canvas actions"]')!.click());
const menuRow = (name: string) => [...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((row) => row.textContent === name)!;

test("Import Figma file settles input, then starts the native import for this canvas client", async () => {
  fixture = createChromeFixture();
  importFig.mockResolvedValue({ state: "pending", operationToken: "op-import" });
  const onSettle = vi.fn(async () => {});
  const project = { meta: new Map([["id", "cp_1"]]) } as never;
  await mount({ onSettle, view: { ...fixture.view, project } });
  await openMenu();
  await act(async () => menuRow("Import Figma file").click());
  expect(onSettle).toHaveBeenCalledOnce();
  expect(importFig).toHaveBeenCalledExactlyOnceWith({ project_id: "cp_1", client_id: "c" });
  expect(document.body.querySelector('[role="menu"]')).toBeNull();
});

test("Import Figma file is unavailable while the canvas cannot be edited", async () => {
  fixture = createChromeFixture();
  await mount({ view: { ...fixture.view, canEdit: false } });
  await openMenu();
  expect(menuRow("Import Figma file").disabled).toBe(true);
});
