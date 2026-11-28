import * as Y from "yjs";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { projectDocFrom } from "@exec-studio/sync";
import { createEditor } from "@exec-studio/core/editor";
import { retryAvailability } from "../components/overlay/retry-availability.js";
import { retryTargets } from "../components/overlay/retry-targets.js";
import { GenerationRetryLayer } from "../components/overlay/GenerationRetryLayer.js";
import { createGenerationOverlayOwner } from "../runtime/generation-overlay-owner.js";
import { useGenerationRetry } from "../runtime/useGenerationRetry.js";
import { classifyRetryError, RETRY_ALREADY, RETRY_UNKNOWN } from "../runtime/generation-retry-copy.js";

const native = vi.hoisted(() => ({ generate: vi.fn() }));
vi.mock("../../../platform/tauri/studio/generation.js", () => ({ studioGenerateImage: native.generate }));
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const theme = { edge: "e", wash: "w", muted: "m", destructive: "d", sweep: "s", sweepMs: 1, fadeMs: 1, reducedMotion: false };
const request = { prompt: "Sunrise", count: 1, refs: [], mode: "create" };
function put(project: ReturnType<typeof projectDocFrom>, id: string, fields: Record<string, unknown>) {
  project.generations.set(id, new Y.Map(Object.entries({
    id, prompt: "Sunrise", total: 1, state: "failed", request, placement: { placeholders: ["n1"] }, ...fields,
  })));
}

describe("retryAvailability (display hint; the host is authoritative)", () => {
  it("is ready for a failed record with a request and no successor", () => {
    const project = projectDocFrom(new Y.Doc());
    put(project, "a", {});
    expect(retryAvailability(project.generations.get("a")!, project.generations.values())).toEqual({ kind: "ready" });
  });
  it("refuses records without a request, not failed, or already retried", () => {
    const project = projectDocFrom(new Y.Doc());
    put(project, "old", { request: undefined });
    put(project, "run", { state: "running" });
    put(project, "a", {});
    put(project, "b", { state: "pending", retryOf: "a" });
    const reason = (id: string) => retryAvailability(project.generations.get(id)!, project.generations.values());
    expect(reason("old")).toEqual({ kind: "unavailable", reason: "no_request" });
    expect(reason("run")).toEqual({ kind: "unavailable", reason: "not_failed" });
    expect(reason("a")).toEqual({ kind: "unavailable", reason: "already_retried" });
    expect(retryTargets(project)).toEqual([]);
  });
  it("targets only retryable failed records, anchored on their placeholders", () => {
    const project = projectDocFrom(new Y.Doc());
    put(project, "a", { placement: { placeholders: ["n1", "n2"] } });
    expect(retryTargets(project)).toEqual([{ generationId: "a", nodeIds: ["n1", "n2"] }]);
  });
});

let root: Root | undefined;
let container: HTMLDivElement | undefined;
afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
  native.generate.mockReset();
});

async function mountLayer(opts: { select?: boolean; retried?: boolean; canEdit?: boolean } = {}) {
  const editor = createEditor({ getViewportSize: () => ({ width: 800, height: 600 }) });
  const node = editor.graph.createNode("RECTANGLE", editor.state.currentPageId, { name: "p", x: 100, y: 100, width: 200, height: 200 });
  const project = projectDocFrom(new Y.Doc());
  put(project, "gen_a", { placement: { placeholders: [node.id] } });
  if (opts.retried) put(project, "gen_b", { state: "pending", retryOf: "gen_a", placement: { placeholders: [node.id] } });
  if (opts.select) editor.select([node.id]);
  const owner = createGenerationOverlayOwner(project, () => theme, () => 0);
  const pane = { current: document.createElement("section") };
  document.body.append(pane.current);
  const calls = { agent: vi.fn() };
  function Harness() {
    const retry = useGenerationRetry({ projectId: "cp_1", clientId: "client-1", isCurrent: () => true });
    return <GenerationRetryLayer editor={editor} owner={owner} pane={pane} retry={retry} canEdit={() => opts.canEdit ?? true} />;
  }
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root!.render(<Harness />));
  return { editor, node, pane: pane.current, calls, project };
}
const button = () => container!.querySelector("button");

describe("GenerationRetryLayer", () => {
  it("is hidden until hover or selection and revealed at the placeholder center", async () => {
    const view = await mountLayer();
    expect(button()!.className).toContain("opacity-0");
    await act(async () => { view.pane.dispatchEvent(new PointerEvent("pointermove", { clientX: 150, clientY: 150 })); });
    expect(button()!.className).toContain("pointer-events-auto");
    await act(async () => { view.pane.dispatchEvent(new PointerEvent("pointermove", { clientX: 700, clientY: 500 })); });
    expect(button()!.className).toContain("opacity-0");
  });
  it("is revealed by selection and renders nothing for an already retried or read-only canvas", async () => {
    await mountLayer({ select: true });
    expect(button()!.className).toContain("pointer-events-auto");
    expect(button()!.textContent).toBe("Retry");
    await act(async () => root!.unmount());
    container!.remove();
    await mountLayer({ retried: true });
    expect(button()).toBeNull();
    await act(async () => root!.unmount());
    container!.remove();
    await mountLayer({ canEdit: false });
    expect(button()).toBeNull();
  });
  it("one click makes exactly one retry call with retry_of and never touches the composer strip", async () => {
    native.generate.mockResolvedValue({ generationId: "gen_b", placeholders: ["n1"] });
    const view = await mountLayer({ select: true });
    await act(async () => button()!.click());
    expect(native.generate.mock.calls).toEqual([[{ project_id: "cp_1", client_id: "client-1", retry_of: "gen_a" }]]);
    expect(view.calls.agent).not.toHaveBeenCalled();
    for (const file of ["GenerationRetryLayer.tsx", "retry-targets.ts"])
      expect(readFileSync(join(__dirname, "../components/overlay", file), "utf8")).not.toMatch(/agent|reclaim/i);
    expect(readFileSync(join(__dirname, "../runtime/useGenerationRetry.ts"), "utf8")).not.toMatch(/reclaim|\.\/useCanvasAgent/);
  });
  it("a second click while one is in flight makes no second call", async () => {
    let finish: (value: unknown) => void = () => {};
    native.generate.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    await mountLayer({ select: true });
    await act(async () => { button()!.click(); });
    await act(async () => { button()!.click(); });
    expect(native.generate).toHaveBeenCalledTimes(1);
    await act(async () => finish({ generationId: "g", placeholders: ["n1"] }));
  });
  it("shows the fixed copy for a lost claim and for an unknown charged outcome, with no automatic retry", async () => {
    native.generate.mockRejectedValueOnce({ code: "conflict", message: "raw", retryable: false });
    await mountLayer({ select: true });
    await act(async () => button()!.click());
    expect(container!.querySelector('[role="status"]')!.textContent).toBe(RETRY_ALREADY);
    native.generate.mockRejectedValueOnce({ code: "host_unresponsive", message: "raw", retryable: true });
    await act(async () => button()!.click());
    expect(container!.querySelector('[role="status"]')!.textContent).toBe(RETRY_UNKNOWN);
    expect(native.generate).toHaveBeenCalledTimes(2);
  });
});

describe("useGenerationRetry outcomes", () => {
  let result: ReturnType<typeof useGenerationRetry>;
  async function probe(isCurrent: () => boolean) {
    function Probe() { result = useGenerationRetry({ projectId: "p", clientId: "c", isCurrent }); return null; }
    container = document.createElement("div");
    root = createRoot(container);
    await act(async () => root!.render(<Probe />));
  }
  it("maps started, unknown_outcome, refused and stale", async () => {
    await probe(() => true);
    native.generate.mockResolvedValueOnce({ generationId: "g", placeholders: ["n"] });
    expect(await act(() => result.retry("a"))).toBe("started");
    native.generate.mockRejectedValueOnce({ code: "idempotency_outcome_unknown", message: "x", retryable: false });
    expect(await act(() => result.retry("a"))).toBe("unknown_outcome");
    native.generate.mockRejectedValueOnce({ code: "budget_exceeded", message: "x", retryable: false });
    expect(await act(() => result.retry("a"))).toBe("refused");
    await act(async () => root!.unmount());
    await probe(() => false);
    native.generate.mockClear();
    expect(await act(() => result.retry("a"))).toBe("stale");
    expect(native.generate).not.toHaveBeenCalled();
  });
  it("a call made while another is in flight is refused without a second purchase", async () => {
    await probe(() => true);
    let finish: (value: unknown) => void = () => {};
    native.generate.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    let first!: Promise<string>;
    await act(async () => { first = result.retry("a"); });
    expect(await act(() => result.retry("a"))).toBe("refused");
    await act(async () => finish({ generationId: "g", placeholders: ["n"] }));
    expect(await first).toBe("started");
    expect(native.generate).toHaveBeenCalledTimes(1);
  });
});


it("gives a later retry instruction without exposing provider details", () => {
  expect(classifyRetryError({ code: "media_generation_unavailable", message: "private provider details" })).toEqual({
    outcome: "refused",
    message: "Media generation is unavailable right now. Try again later.",
  });
});
