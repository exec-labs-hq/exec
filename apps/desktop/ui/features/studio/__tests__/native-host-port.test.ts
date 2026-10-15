// Owning self-tests of NativeHostFixture against the REAL bundled Host over JSON (needs the globalSetup `studioHostDir`)
// plus one disposable fake host for a replica failure. A compile/harness failure here is not product RED; results are recorded by
// the supervisor in the manifest proof ledger.
import { chmod } from "node:fs/promises";
import * as Y from "yjs";
import { afterEach, expect, test, vi } from "vitest";
import { createProjectGraph, projectDocFrom } from "@exec-studio/sync";
import { makeFakeHost } from "./support/fake-host-script.js";
import { createNativeHostFixture } from "./support/native-host-port.js";
import { parseRenderResult, renderSeed } from "./support/native-render-seed.js";

afterEach(() => { vi.restoreAllMocks(); });

test("probes use wire ops; the exact diff applies to an owned replica; seed ids come from the copied render result", async () => {
  const fx = await createNativeHostFixture();
  expect(await fx.readTitle()).toBe("Canvas");
  expect(await fx.readHistory("client-a")).toMatchObject({ canUndo: false, canRedo: false });
  const seed = await renderSeed(fx);                                  // real agent render; validated shape; no person fallback
  expect(seed.nodeIds[0]).toBe(seed.result.id);
  const owned = new Y.Doc();
  try {
    const full = await fx.readUpdate();
    Y.applyUpdate(owned, full);
    const frontier = Y.encodeStateVector(owned);
    await fx.tool("update_node", { id: seed.id, x: 70 }, "agent:mcp:remote");
    const diff = await fx.readUpdate(frontier);                       // exactly the host's bytes, never re-encoded
    expect(diff).toBeInstanceOf(Uint8Array);
    expect(diff.length).toBeLessThan((await fx.readUpdate()).length);  // a diff, not a full state
    Y.applyUpdate(owned, diff);
    expect(createProjectGraph(projectDocFrom(owned)).getNode(seed.id)?.x).toBe(70);
    const replica = await fx.readReplica();
    try { expect(replica.graph.getNode(seed.id)?.x).toBe(70); } finally { replica.destroy(); }
    const event = await fx.waitForEvent((e) => e.name === "sync.update" && (e.data.origin as { actor?: string }).actor === "agent:mcp:remote");
    expect(typeof event.data.update).toBe("string");
  } finally { owned.destroy(); }
});

test.each([
  ["accepts the copied shape", { id: "1:2", name: "Seed", type: "RECTANGLE", children: [] }, true],
  ["accepts siblings and warnings", { id: "1:2", name: "", type: "FRAME", children: ["1:3"], warnings: [{}], siblings: [{ id: "1:4", name: "B", type: "TEXT" }] }, true],
  ["rejects an array", [{ id: "1:2" }], false],
  ["rejects null", null, false],
  ["rejects an invented nodeIds key", { id: "1:2", name: "S", type: "FRAME", children: [], nodeIds: ["1:2"] }, false],
  ["rejects an empty root id", { id: "", name: "S", type: "FRAME", children: [] }, false],
  ["rejects an empty type", { id: "1:2", name: "S", type: "", children: [] }, false],
  ["rejects a non-string child", { id: "1:2", name: "S", type: "FRAME", children: [3] }, false],
  ["rejects non-array warnings", { id: "1:2", name: "S", type: "FRAME", children: [], warnings: "x" }, false],
  ["rejects a sibling without name", { id: "1:2", name: "S", type: "FRAME", children: [], siblings: [{ id: "1:4", type: "TEXT" }] }, false],
  ["rejects a sibling without type", { id: "1:2", name: "S", type: "FRAME", children: [], siblings: [{ id: "1:4", name: "B" }] }, false],
  ["rejects an extra sibling key", { id: "1:2", name: "S", type: "FRAME", children: [], siblings: [{ id: "1:4", name: "B", type: "TEXT", x: 1 }] }, false],
  ["rejects a repeated node id", { id: "1:2", name: "S", type: "FRAME", children: ["1:2"] }, false],
])("parseRenderResult %s", (_name, value, accepted) => {
  if (accepted) expect(parseRenderResult(value)).toBe(value);        // the SAME object: real adapter output preserved
  else expect(() => parseRenderResult(value)).toThrow("FIXTURE ERROR");
});

test("tool() refuses a person actor SYNCHRONOUSLY (toThrow), other refusals reject", async () => {
  const fx = await createNativeHostFixture();
  expect(() => fx.tool("update_node", {}, "person:test")).toThrow("agent actors only");
  await fx.kill();
  await expect(fx.call("sync.stateVector")).rejects.toThrow("not accepting");
  expect(() => fx.events()).toThrow("not accepting");
});

test("a replica read that fails after the document exists destroys that document (no leak) and the fixture still disposes", async () => {
  const fake = await makeFakeHost({ mode: "ready-only", respond: true, update: "/////w==" });   // 4 bytes of 0xFF: not a Yjs update
  const destroy = vi.spyOn(Y.Doc.prototype, "destroy");
  try {
    const fx = await createNativeHostFixture({ hostDir: fake.dir });
    await expect(fx.readReplica()).rejects.toBeDefined();            // FIXTURE ERROR if the garbage update were accepted
    expect(destroy).toHaveBeenCalledTimes(1);
    await fx.dispose();
  } finally { await fake.remove(); }
});

test("durable restart: a flushed edit survives a graceful restart and history restarts at revision zero", async () => {
  const fx = await createNativeHostFixture();
  await fx.call("project.edit", { clientId: "client-a", edit: { kind: "title", title: "Persisted" } });
  expect(await fx.readHistory("client-a")).toMatchObject({ canUndo: true });
  await fx.restart();
  expect(fx.state()).toBe("running");
  expect(await fx.readTitle()).toBe("Persisted");
  expect(await fx.readHistory("client-a")).toMatchObject({ revision: 0, canUndo: false });
});

test("an edit is eventually saved by the real host (no timing is asserted beyond the five second wait bound)", async () => {
  const fx = await createNativeHostFixture();
  await fx.call("project.edit", { clientId: "client-a", edit: { kind: "title", title: "Saved" } });
  await fx.waitForEvent((e) => e.name === "project.saved");
});

test.skipIf(typeof process.getuid === "function" && process.getuid() === 0)(
  "a save that cannot be written is reported by the real host and the edit stays available",
  async () => {
    const fx = await createNativeHostFixture();
    try {
      await chmod(fx.projectDir, 0o500);                              // owned temporary directory only
      await fx.call("project.edit", { clientId: "client-a", edit: { kind: "title", title: "Unsaved" } });
      await fx.waitForEvent((e) => e.name === "project.saveFailed");
      expect(await fx.readTitle()).toBe("Unsaved");                   // the live document still has the edit
    } finally { await chmod(fx.projectDir, 0o700); }
  },
);
