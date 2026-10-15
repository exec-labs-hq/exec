import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import { PANELS_KEY, createPanelsStore, visiblePanels } from "../runtime/canvas-panels.js";
import { useCanvasPanels } from "../runtime/useCanvasPanels.js";
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const memory = () => {
  const data = new Map<string, string>();
  return { data, getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) } as Storage & { data: Map<string, string> };
};

test("a fresh store shows Layers and hides the inspector", () => {
  expect(createPanelsStore(memory()).get()).toEqual({ left: true, inspector: false, focus: "left" });
});

test("toggling opens one panel, records it as the focus, and persists the preference", () => {
  const storage = memory();
  const store = createPanelsStore(storage);
  store.toggle("left");
  expect(store.get().left).toBe(false);
  store.toggle("left");
  expect(store.get()).toEqual({ left: true, inspector: false, focus: "left" });
  store.toggle("inspector");
  expect(store.get()).toEqual({ left: true, inspector: true, focus: "inspector" });
  store.toggle("inspector");
  expect(store.get().inspector).toBe(false);
  expect(JSON.parse(storage.data.get(PANELS_KEY)!)).toEqual(store.get());
  expect(createPanelsStore(storage).get()).toEqual(store.get());
});

test("missing, malformed, oversized or unavailable storage yields the defaults", () => {
  const hidden = { left: true, inspector: false, focus: "left" };
  for (const raw of ["", "not json", "[]", '{"left":"yes"}', '{"left":true,"inspector":1}', '{"left":true,"inspector":false,"focus":"bottom"}', "x".repeat(5000)]) {
    const storage = memory();
    storage.data.set(PANELS_KEY, raw);
    expect(createPanelsStore(storage).get(), raw.slice(0, 20)).toEqual(hidden);
  }
  const broken = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("denied"); } } as unknown as Storage;
  const store = createPanelsStore(broken);
  expect(store.get()).toEqual(hidden);
  store.toggle("left"); // a failing write keeps the in-memory preference and never throws
  expect(store.get().left).toBe(false);
  expect(createPanelsStore(undefined).get()).toEqual(hidden);
});

test("subscribers hear every change and can unsubscribe", () => {
  const store = createPanelsStore(memory());
  let calls = 0;
  const off = store.subscribe(() => { calls += 1; });
  store.toggle("left");
  store.toggle("left");
  off();
  store.toggle("left");
  expect(calls).toBe(2);
});

test("visiblePanels applies the width rules", () => {
  const both = { left: true, inspector: true, focus: "left" as const };
  expect(visiblePanels(both, 960)).toEqual({ left: true, inspector: true });
  expect(visiblePanels(both, 720)).toEqual({ left: true, inspector: true });
  expect(visiblePanels(both, 719)).toEqual({ left: true, inspector: false });
  expect(visiblePanels({ ...both, focus: "inspector" }, 600)).toEqual({ left: false, inspector: true });
  expect(visiblePanels({ left: true, inspector: false, focus: "inspector" }, 600)).toEqual({ left: true, inspector: false });
  expect(visiblePanels(both, 479)).toEqual({ left: false, inspector: false });
  expect(visiblePanels({ left: false, inspector: false, focus: "left" }, 960)).toEqual({ left: false, inspector: false });
});

let container: HTMLDivElement;
beforeEach(() => { container = document.createElement("div"); document.body.append(container); });
afterEach(() => container.remove());

test("two canvas tabs share one preference and re-render together", async () => {
  const store = createPanelsStore(memory());
  const seen: string[] = [];
  function Probe({ name }: { name: string }) {
    const { panels, toggle } = useCanvasPanels(store);
    seen.push(`${name}:${panels.left}`);
    return <button type="button" data-name={name} onClick={() => toggle("left")} />;
  }
  const root = createRoot(container);
  await act(async () => root.render(<><Probe name="a" /><Probe name="b" /></>));
  await act(async () => container.querySelector<HTMLButtonElement>('[data-name="a"]')!.click());
  expect(seen.slice(-2).sort()).toEqual(["a:false", "b:false"]);
  await act(async () => root.unmount());
});
