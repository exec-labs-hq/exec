// Real Host project identities and JSON operations for lifecycle fixtures.
// Additional projects are created without opening them, so the twelve-project
// control loads clients only when the real hooks request their opens.
import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { StudioProjectOpenResult } from "../../../../platform/tauri/studio/contracts.js";
import type { CanvasWorkspaceTab } from "../../../../entities/workspace-tab/model/types.js";
import type { NativeHostFixture } from "./native-host-port.js";

interface Dirs { projectDir: string; wiringDir: string; blobDir: string }
interface Entry { key: string; projectId: string; slug: string; dirs: Dirs; initial: boolean }

export interface RestoreProjects {
  id(key: string): string;
  slug(key: string): string;
  tab(key: string, threadId: string): CanvasWorkspaceTab;
  /** Delegates for the mocked typed platform commands. Arguments are the platform commands' snake_case shapes. */
  open(args: { slug: string; client_id: string; state_vector?: string }): Promise<StudioProjectOpenResult>;
  close(args: { project_id: string; client_id: string }): Promise<Record<string, unknown>>;
  push(args: { project_id: string; client_id: string; update: string; origin: { label: string } }): Promise<Record<string, unknown>>;
}

export async function prepareProjects(fx: NativeHostFixture, keys: readonly string[]): Promise<RestoreProjects> {
  const entries = new Map<string, Entry>();
  const canvasesDir = dirname(fx.projectDir);
  const wiringDir = dirname(fx.wiringDir);
  const rootDir = dirname(canvasesDir);
  for (const [index, key] of keys.entries()) {
    if (index === 0) {
      entries.set(key, { key, projectId: fx.projectId, slug: "canvas", initial: true,
        dirs: { projectDir: fx.projectDir, wiringDir: fx.wiringDir, blobDir: fx.blobDir } });
      continue;
    }
    const dirs = { projectDir: join(canvasesDir, `canvas-${key}`), wiringDir: join(wiringDir, `canvas-${key}`), blobDir: join(rootDir, `blobs-${key}`) };
    await Promise.all([mkdir(dirs.projectDir, { recursive: true }), mkdir(dirs.wiringDir), mkdir(dirs.blobDir)]);
    const created = await fx.dispatch("project.create", { projectDir: dirs.projectDir, title: `Canvas ${key}` });
    entries.set(key, { key, projectId: String(created.projectId), slug: `canvas-${key}`, dirs, initial: false });
  }
  const byKey = (key: string) => {
    const found = entries.get(key);
    if (!found) throw new Error(`FIXTURE ERROR (not RED): unknown project key ${key}`);
    return found;
  };
  const bySlug = (slug: string) => {
    const found = [...entries.values()].find((entry) => entry.slug === slug);
    if (!found) throw new Error(`FIXTURE ERROR (not RED): unknown slug ${slug}`);
    return found;
  };
  return {
    id: (key) => byKey(key).projectId,
    slug: (key) => byKey(key).slug,
    tab: (key, threadId) => ({
      id: `tab-${key}`, kind: "canvas", projectId: byKey(key).projectId, slug: byKey(key).slug,
      threadId, title: `Canvas ${key}`, pageId: null,
    }),
    open(args) {
      const entry = bySlug(args.slug);
      const vector = args.state_vector || undefined;
      if (entry.initial) return fx.open(args.client_id, vector);        // already loaded by the fixture; same real project.open
      return fx.dispatch("project.open", { ...entry.dirs, clientId: args.client_id, actor: "person:test",
        ...(vector === undefined ? {} : { stateVector: vector }) }) as unknown as Promise<StudioProjectOpenResult>;
    },
    close: (args) => fx.dispatch("project.close", { projectId: args.project_id, clientId: args.client_id }),
    push: (args) => fx.dispatch("sync.push", { projectId: args.project_id, clientId: args.client_id, update: args.update,
      origin: { actor: "person:test", label: args.origin.label } }),
  };
}
