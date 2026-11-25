import * as Y from "yjs";
import { describe, expect, it, vi } from "vitest";
import { projectDocFrom } from "@exec-studio/sync";
import type { GenerationOverlayTheme } from "@exec-studio/core/canvas";
import { generationItems } from "../components/overlay/generation-items.js";
import { createGenerationOverlayOwner } from "../runtime/generation-overlay-owner.js";

const theme: GenerationOverlayTheme = {
  edge: "e", wash: "w", muted: "m", destructive: "d", sweep: "s",
  sweepMs: 1000, fadeMs: 200, reducedMotion: false,
};

function put(project: ReturnType<typeof projectDocFrom>, id: string, fields: Record<string, unknown>) {
  project.generations.set(id, new Y.Map(Object.entries({
    prompt: "Warm sunrise", total: 2, state: "pending", placement: { placeholders: ["n1", "n2"] }, ...fields,
  })));
}

describe("generation placeholder items (design 8.4)", () => {
  it("maps open and failed requests per placeholder and skips done, cancelled and malformed", () => {
    const project = projectDocFrom(new Y.Doc());
    put(project, "a", {});
    put(project, "b", { state: "failed" });
    put(project, "c", { state: "done" });
    put(project, "d", { state: "cancelled" });
    put(project, "e", { total: 9 });
    const items = generationItems(project, new Map(), () => 5);
    expect(items.map(item => [item.nodeId, item.state, item.label, item.caption])).toEqual([
      ["n1", "pending", "Warm sunrise", "1 of 2"], ["n2", "pending", "Warm sunrise", "2 of 2"],
      ["n1", "failed", "Generation failed", "1 of 2"], ["n2", "failed", "Generation failed", "2 of 2"],
    ]);
  });

  it("hides a failed request once a later request retries it, and shows it again when the retry is gone", () => {
    const project = projectDocFrom(new Y.Doc());
    put(project, "a", { id: "a", state: "failed" });
    put(project, "b", { id: "b", state: "pending", retryOf: "a" });
    expect(generationItems(project, new Map(), () => 0).map(item => [item.nodeId, item.state])).toEqual([
      ["n1", "pending"], ["n2", "pending"],
    ]);
    project.generations.delete("b");
    expect(generationItems(project, new Map(), () => 0).map(item => item.state)).toEqual(["failed", "failed"]);
  });

  it("fades a finished request only when its completion was observed", () => {
    const project = projectDocFrom(new Y.Doc());
    put(project, "c", { state: "done" });
    const items = generationItems(project, new Map([["c", 42]]), () => 0);
    expect(items.map(item => [item.state, item.since])).toEqual([["done", 42], ["done", 42]]);
  });

  it("keeps legacy audio receipts out of Canvas overlays and retry targets", () => {
    const project = projectDocFrom(new Y.Doc());
    put(project, "voice", { kind: "voice", text: "Meet Pulse.", total: 1, state: "running" });
    put(project, "music", { kind: "music", id: "music", total: 1, state: "failed", request: { kind: "music" } });
    put(project, "image", { kind: "image", total: 1, state: "pending" });
    const before = Y.encodeStateAsUpdate(project.doc);
    const owner = createGenerationOverlayOwner(project, () => theme, () => 0);
    expect(owner.getGenerationOverlay()?.items).toEqual([
      expect.objectContaining({ label: "Warm sunrise", caption: "Queued" }),
    ]);
    expect(owner.getRetryTargets()).toEqual([]);
    expect(Y.encodeStateAsUpdate(project.doc)).toEqual(before);
  });

  it("clips a long prompt to 80 characters", () => {
    const project = projectDocFrom(new Y.Doc());
    put(project, "a", { prompt: "x".repeat(500) });
    expect(generationItems(project, new Map(), () => 0)[0]!.label).toHaveLength(80);
  });

  it("shows partial failure only on missing images with the delivered count and no full-batch retry", () => {
    const project = projectDocFrom(new Y.Doc());
    put(project, "partial", { id: "partial", state: "failed", partial: true, done: 1, request: { prompt: "Sunrise" } });
    const owner = createGenerationOverlayOwner(project, () => theme, () => 0);
    expect(owner.getGenerationOverlay()?.items).toEqual([
      expect.objectContaining({ nodeId: "n2", state: "failed", label: "1 of 2 images generated", caption: "2 of 2" }),
    ]);
    expect(owner.getRetryTargets()).toEqual([]);
  });
});

describe("generation overlay owner", () => {
  it("returns null with nothing to draw and never writes the document", () => {
    const project = projectDocFrom(new Y.Doc());
    const owner = createGenerationOverlayOwner(project, () => theme, () => 0);
    expect(owner.getGenerationOverlay()).toBeNull();
    put(project, "a", {});
    const before = Y.encodeStateAsUpdate(project.doc);
    owner.subscribe(() => {})();
    expect(owner.getGenerationOverlay()?.items).toHaveLength(2);
    expect(Y.encodeStateAsUpdate(project.doc)).toEqual(before);
  });

  it("repaints on each change, stamps the start and the finish on its own clock, and unsubscribes", () => {
    const project = projectDocFrom(new Y.Doc());
    let clock = 100;
    const owner = createGenerationOverlayOwner(project, () => theme, () => clock);
    const repaint = vi.fn();
    const off = owner.subscribe(repaint);
    put(project, "a", {});
    expect(repaint).toHaveBeenCalledTimes(1);
    expect(owner.getGenerationOverlay()?.items[0]).toMatchObject({ state: "pending", since: 100 });
    clock = 400;
    project.generations.get("a")!.set("state", "done");
    expect(owner.getGenerationOverlay()?.items[0]).toMatchObject({ state: "done", since: 400 });
    off();
    project.generations.get("a")!.set("state", "done");
    project.generations.set("b", new Y.Map());
    expect(repaint.mock.calls.length).toBe(2);
  });

  it("a request already done when first seen never fades in", () => {
    const project = projectDocFrom(new Y.Doc());
    put(project, "a", { state: "done" });
    const owner = createGenerationOverlayOwner(project, () => theme, () => 0);
    expect(owner.getGenerationOverlay()).toBeNull();
  });
});
