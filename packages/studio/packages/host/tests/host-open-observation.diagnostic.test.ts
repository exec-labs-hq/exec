import { expect, it, vi } from "vitest";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as Y from "yjs";
import { readProject } from "@exec-studio/project";
import { projectDocFrom } from "@exec-studio/sync";
import { HostRuntime } from "../src/runtime";
import { OpenMeter, type OpenObservation } from "./host-open-observation-meter";
import { nativeNodesCopy, sha256 } from "./host-open-observation-fixture";
import { observeHostOpen } from "./host-open-observation-wrappers";

// Native ESM exports are non-configurable; replace only this export with a real-function spy.
vi.mock("yjs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("yjs")>();
  return { ...actual, encodeStateAsUpdate: (...args: Parameters<typeof actual.encodeStateAsUpdate>) =>
    actual.encodeStateAsUpdate(...args) };
});

const fixtureDir = process.env.EXEC_CANVAS_HOST_OBSERVE_FIXTURE;
const outputDir = process.env.EXEC_CANVAS_HOST_OBSERVE_OUTPUT;
const root = fileURLToPath(new URL("../../../../../", import.meta.url));
const codecFile = "packages/studio/packages/sync/src/codec.ts";
interface OpenReply {
  projectId: string;
  update: string;
}
interface Result extends OpenObservation {
  canonicalBytes: number;
  snapshotBytes: number;
  envelopeBytes: number;
  nodes: number;
  dirtyAfterOpen: boolean;
}

async function preserveContext() {
  if (!outputDir || !isAbsolute(outputDir)) {
    throw new Error("An absolute exclusive diagnostic output directory is required");
  }
  await mkdir(outputDir, { recursive: false });
  const files = [codecFile, "packages/studio/packages/sync/src/clone-node-field.ts",
    "packages/studio/package-lock.json", "packages/studio/vitest.config.ts",
    "packages/studio/packages/host/src/runtime.ts", "packages/studio/packages/host/src/projects.ts",
    "packages/studio/packages/host/src/session.ts", "packages/studio/packages/host/src/session-load.ts",
    "packages/studio/packages/host/src/cache.ts", "packages/studio/packages/host/src/document-validation.ts",
    "packages/studio/packages/host/src/validated-session-document.ts",
    "packages/studio/packages/project/src/read.ts", "packages/studio/packages/sync/src/binding.ts",
    "packages/studio/packages/sync/src/project-graph.ts", "packages/studio/packages/sync/src/graph-sync.ts",
    "packages/studio/packages/core/src/editor/create.ts", "packages/studio/packages/core/src/layout.ts",
    "packages/studio/packages/host/tests/host-open-observation.diagnostic.test.ts",
    "packages/studio/packages/host/tests/host-open-observation-meter.ts",
    "packages/studio/packages/host/tests/host-open-observation-wrappers.ts",
    "packages/studio/packages/host/tests/host-open-observation-fixture.ts"];
  const hashes: Record<string, string> = {};
  for (const file of files) {
    const bytes = await readFile(join(root, file));
    hashes[file] = sha256(bytes);
    if (file === codecFile) {
      await writeFile(join(outputDir, "codec.source.ts"), bytes, { flag: "wx" });
    }
  }
  await writeFile(join(outputDir, "source-context.json"), JSON.stringify({
    node: process.version, platform: process.platform, architecture: process.arch,
    mode: "unbundled-vitest-actual-host", hashes,
    note: "Module wrappers add overhead. Spans overlap. This is not native end-to-end timing.",
  }, null, 2), { flag: "wx" });
  return hashes[codecFile];
}

it.skipIf(!fixtureDir || !outputDir)(
  "attributes actual Host opens of the copied curated 2,000-node canonical fixture",
  async () => {
    const originalCodec = await preserveContext();
    const meter = new OpenMeter();
    const restoreClone = observeHostOpen(meter);
    const results: Record<string, Result> = {};
    try {
      for (const mode of ["canonicalMiss", "acceptedRecovery", "invalidRecoveryFallback"] as const) {
        const saved = await nativeNodesCopy(fixtureDir!);
        const runtime = new HostRuntime({ emit: () => {} });
        try {
          const clock = typeof saved.canonicalClock === "number" ? saved.canonicalClock : 0;
          if (mode !== "canonicalMiss") {
            const cacheSource = await readProject(saved.dir);
            try {
              cacheSource.project.meta.set("clock", clock + 23);
              if (mode === "invalidRecoveryFallback") {
                const node = [...cacheSource.project.nodes.values()]
                  .find((item) => item.get("type") === "RECTANGLE")!;
                node.set("opacity", 2);
              }
              await saved.prepareCache(cacheSource.project);
            } finally {
              cacheSource.project.doc.destroy();
            }
          }
          const row = meter.start();
          const opened = await meter.async("dispatch", async () =>
            await runtime.dispatch("project.open", {
              projectDir: saved.dir, wiringDir: saved.wiringDir, blobDir: saved.blobDir,
              clientId: "diagnostic-a", actor: "person:diagnostic",
            }) as OpenReply,
          );
          const session = runtime.projects.get(opened.projectId);
          const dirtyAfterOpen = session.autosave.dirty;
          session.autosave.paused = true;
          const envelope = meter.sync("envelopeJson", () => JSON.stringify({
            t: "res", id: 1, ok: true, value: opened,
          }));
          meter.active = undefined;
          results[mode] = { ...row, canonicalBytes: saved.canonicalBytes,
            snapshotBytes: Buffer.byteLength(opened.update, "base64"),
            envelopeBytes: Buffer.byteLength(envelope), nodes: session.editor.graph.nodes.size,
            dirtyAfterOpen };
          expect(row.recoveryAccepted).toBe(mode === "acceptedRecovery");
          expect(dirtyAfterOpen).toBe(mode === "acceptedRecovery");
          expect(session.project.meta.get("clock")).toBe(
            mode === "acceptedRecovery" ? clock + 23 : saved.canonicalClock,
          );
          expect(session.editor.graph.nodes.size).toBe(2002);
          expect(row.spans.canonicalRead.calls).toBe(1);
          expect(row.spans.loadSession.calls).toBe(1);
          expect(row.spans.sessionConstruction.calls).toBe(1);
          expect(row.spans.graphProjection.calls).toBe(1);
          expect(row.spans.importedGraphBinding.calls).toBe(1);
          expect(row.spans.layout.calls).toBe(1);
          expect(row.work.createNodeWithId).toBe(2002);
          expect(row.work.projectionDecode).toBe(2002);
          expect(row.work.bindingDecode ?? 0).toBe(0);
          expect(row.work.bindingUpdateNode ?? 0).toBe(0);
          await saved.assertUnchanged();

          if (mode === "canonicalMiss") {
            const attachedRow = meter.start();
            const attached = await meter.async("dispatch", async () =>
              await runtime.dispatch("project.open", {
                projectDir: saved.dir, wiringDir: saved.wiringDir, blobDir: saved.blobDir,
                clientId: "diagnostic-b", actor: "person:diagnostic",
                stateVector: Buffer.from(Y.encodeStateVector(session.project.doc)).toString("base64"),
              }) as OpenReply,
            );
            meter.active = undefined;
            expect(runtime.projects.get(attached.projectId)).toBe(session);
            expect(attachedRow.spans.loadSession).toBeUndefined();
            expect(attachedRow.work.projectionDecode).toBeUndefined();
            expect(session.clients.size).toBe(2);
            results.liveAttach = { ...attachedRow, canonicalBytes: saved.canonicalBytes,
              snapshotBytes: Buffer.byteLength(attached.update, "base64"),
              envelopeBytes: Buffer.byteLength(JSON.stringify({ t: "res", id: 2, ok: true, value: attached })), nodes: 2002,
              dirtyAfterOpen: session.autosave.dirty };
          }

          const remote = projectDocFrom(new Y.Doc());
          try {
            Y.applyUpdate(remote.doc, Buffer.from(opened.update, "base64"));
            expect(remote.nodes.toJSON()).toEqual(session.project.nodes.toJSON());
            expect(remote.meta.toJSON()).toEqual(session.project.meta.toJSON());
            const node = [...session.editor.graph.nodes.values()]
              .find((item) => item.type === "RECTANGLE")!;
            const vector = Y.encodeStateVector(session.project.doc);
            const changedX = node.x + 1;
            remote.nodes.get(node.id)!.set("x", changedX);
            Y.applyUpdate(session.project.doc, Y.encodeStateAsUpdate(remote.doc, vector));
            session.binding.flush();
            expect(session.editor.graph.getNode(node.id)!.x).toBe(changedX);
            await saved.assertUnchanged();
          } finally {
            remote.doc.destroy();
          }
        } finally {
          meter.active = undefined;
          try {
            for (const session of runtime.projects.sessions.values()) session.autosave.paused = true;
            await runtime.shutdown();
          } finally {
            await saved.cleanup();
            vi.clearAllMocks();
          }
        }
      }
      expect(sha256(await readFile(join(root, codecFile)))).toBe(originalCodec);
      await writeFile(join(outputDir!, "results.json"), JSON.stringify({ schema: 1, results }, null, 2),
        { flag: "wx" });
      console.log("EXEC_CANVAS_HOST_OPEN_DIAGNOSTIC", JSON.stringify({ schema: 1, results }));
    } finally {
      meter.active = undefined;
      restoreClone();
      vi.restoreAllMocks();
    }
  },
);
