// Test-only NativeHostFixture over the ADAPTED copied child (contracts 11.10.1). Real bundled Host over JSON; no Host
// source import, no fabricated Host types, no realm-global replacement. Lifecycle ownership lives in native-host-owner.ts.
import { mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { inject } from "vitest";
import * as Y from "yjs";
import { createProjectGraph, projectDocFrom } from "@exec-studio/sync";
import type { SceneGraph } from "@exec-studio/scene-graph";
import { decode, encode } from "../../runtime/project-bytes.js";
import type { StudioHistoryState, StudioProjectOpenResult } from "../../../../platform/tauri/studio/contracts.js";
import { startChild } from "./native-host-child.js";
import { createHostOwner, DEFAULT_TIMEOUTS, type Timeouts, type VisibleState } from "./native-host-owner.js";

export { UncertainCleanupError, liveOwnerCount, MAX_FIXTURES } from "./native-host-owner.js";
export type HostEvent = { t: "evt"; name: string; data: Record<string, unknown> };
export interface ReplicaSnapshot { doc: Y.Doc; graph: SceneGraph; pages: readonly string[]; destroy(): void }
declare module "vitest" { interface ProvidedContext { studioHostDir: string } }

export interface NativeHostFixture {
  readonly projectId: string; readonly projectDir: string; readonly wiringDir: string; readonly blobDir: string;
  state(): VisibleState;
  // Async ports (call/dispatch/open/read*/waitForEvent/kill/dispose) REJECT when refused. Two ports THROW
  // SYNCHRONOUSLY (assert with toThrow): tool() with a non-agent actor, and events() when not accepting requests.
  call(op: string, args?: Record<string, unknown>): Promise<Record<string, unknown>>;
  dispatch(op: string, args: Record<string, unknown>): Promise<Record<string, unknown>>;
  open(clientId: string, stateVector?: string): Promise<StudioProjectOpenResult>;
  readTitle(): Promise<string>;
  readHistory(clientId: string): Promise<StudioHistoryState>;
  /** Exact host bytes for the probe client: full without a vector, otherwise exactly the diff. Never re-encoded. */
  readUpdate(stateVector?: Uint8Array): Promise<Uint8Array>;
  /** FULL update only. */
  readReplica(): Promise<ReplicaSnapshot>;
  tool(tool: string, args: Record<string, unknown>, agentActor: string, runId?: string): Promise<Record<string, unknown>>;
  events(name?: string): readonly HostEvent[];
  /** timeoutMs must be positive; clamped to 5 s. */
  waitForEvent(match: (event: HostEvent) => boolean, timeoutMs?: number): Promise<HostEvent>;
  restart(): Promise<void>;
  kill(): Promise<void>;
  dispose(): Promise<void>;
}
export interface FixtureOptions { start?: typeof startChild; hostDir?: string; timeouts?: Partial<Timeouts> }
export { DEFAULT_TIMEOUTS };

export async function createNativeHostFixture(options: FixtureOptions = {}): Promise<NativeHostFixture> {
  const hostDir = options.hostDir ?? inject("studioHostDir");        // explicit directory; never the copied relative default
  const owner = await createHostOwner(options.start ?? startChild, hostDir, options.timeouts);
  const fx = {} as NativeHostFixture;
  let dirs = { projectDir: "", wiringDir: "", blobDir: "" };
  const rawOpen = (clientId: string, stateVector?: string) =>
    owner.active().request("project.open", { ...dirs, clientId, actor: "person:test",
      ...(stateVector === undefined ? {} : { stateVector }) }) as unknown as Promise<StudioProjectOpenResult>;
  Object.assign(fx, {
    state: () => owner.state(),
    dispatch: async (op: string, args: Record<string, unknown>) => owner.active().request(op, args),
    call: async (op: string, args: Record<string, unknown> = {}) => owner.active().request(op, { projectId: fx.projectId, ...args }),
    open: async (clientId: string, stateVector?: string) => rawOpen(clientId, stateVector),
    async readTitle() { return (await rawOpen("probe")).title; },
    async readHistory(clientId: string) { return (await rawOpen(clientId)).history; },
    async readUpdate(vector?: Uint8Array) {
      return decode((await rawOpen("probe", vector === undefined ? undefined : encode(vector))).update);
    },
    async readReplica() {
      const update = await fx.readUpdate();                          // nothing allocated yet if the read fails
      const doc = new Y.Doc();
      try {
        Y.applyUpdate(doc, update);
        const project = projectDocFrom(doc);
        return { doc, graph: createProjectGraph(project), pages: project.pages.toArray(), destroy: () => doc.destroy() };
      } catch (error) { doc.destroy(); throw error; }
    },
    tool(tool: string, args: Record<string, unknown>, agentActor: string, runId?: string) {
      if (!agentActor.startsWith("agent:")) throw new Error("tool() accepts agent actors only");
      return fx.call("tool.call", { tool, args, actor: agentActor, ...(runId ? { runId } : {}) });
    },
    events: (name?: string) => owner.active().events.filter((e) => name === undefined || e.name === name) as HostEvent[],
    async waitForEvent(match: (event: HostEvent) => boolean, timeoutMs = 5_000) {
      if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new RangeError("waitForEvent timeout must be positive");
      const until = Date.now() + Math.min(timeoutMs, 5_000);
      for (;;) {
        const hit = (owner.active().events as HostEvent[]).find(match);
        if (hit) return hit;
        if (Date.now() > until) throw new Error("Studio host event timed out");
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    },
    restart: () => owner.restart(dirs.blobDir),
    kill: async () => owner.kill(),
    dispose: () => owner.dispose(),
  });
  try {
    owner.setRoot(await realpath(owner.root()));
    const root = owner.root();
    dirs = { projectDir: join(root, "canvases", "canvas"), wiringDir: join(root, ".exec", "design", "canvas"), blobDir: join(root, "blobs") };
    await Promise.all([mkdir(dirs.projectDir, { recursive: true }), mkdir(dirs.wiringDir, { recursive: true }), mkdir(dirs.blobDir)]);
    Object.assign(fx, dirs);
    await owner.spawnReady(dirs.blobDir);
    owner.markRunning();
    const created = await owner.active().request("project.create", { projectDir: dirs.projectDir, title: "Canvas" });
    Object.assign(fx, { projectId: String(created.projectId) });
    await rawOpen("client-a");
    return fx;
  } catch (error) {
    owner.markFailed();
    try { await owner.dispose(); }
    catch (cleanup) { throw new AggregateError([error, cleanup], "Setup failed and cleanup is uncertain; the fixture stays registered"); }
    throw error;
  }
}
