import { randomUUID } from "node:crypto";
import {
  mkdir,
  readFile,
  writeFile,
  unlink,
  rename,
  readdir,
} from "node:fs/promises";
import { join } from "node:path";
import * as Y from "yjs";
import { afterEach, expect, it, vi } from "vitest";
import { readGenerations, readProject, mediaRelativePath } from "@exec-studio/project";
import * as files from "@exec-studio/project/files";
import * as preview from "../src/preview";
import { computeImageHash } from "@exec-studio/scene-graph";
import { hostFixture } from "./fixtures";

vi.mock("@exec-studio/tools", async (original) => ({
  ...(await original<typeof import("@exec-studio/tools")>()),
  screenshot: vi.fn(async () => ({
    png: Buffer.from("derived preview").toString("base64"),
    width: 1200,
    height: 600,
  })),
}));
afterEach(() => vi.restoreAllMocks());

async function stage(fixture: Awaited<ReturnType<typeof hostFixture>>) {
  const projectDir = join(fixture.root, `stage-${randomUUID()}`);
  const token = randomUUID();
  await mkdir(projectDir);
  await writeFile(join(projectDir, ".studio-duplicate-lease"), token, {
    flag: "wx",
  });
  return {
    projectDir,
    wiringDir: join(fixture.root, `wiring-${randomUUID()}`),
    title: "Duplicate",
    slug: "duplicate",
    stageLease: { token },
    clientId: "client-a",
  };
}

it("snapshots unsaved committed state with fresh identity and exact media/history metadata", async () => {
  const fixture = await hostFixture();
  fixture.session.autosave.paused = true;
  const originalDisk = await readFile(
    join(fixture.projectDir, "canvas.json"),
    "utf8",
  );
  await fixture.call("project.edit", {
    clientId: "client-a",
    edit: { kind: "title", title: "Unsaved" },
  });
  const graph = fixture.session.editor.graph;
  const node = graph.createNode("RECTANGLE", graph.getPages()[0].id, {
    name: "Unsaved node",
    pluginData: [{ pluginId: "studio", key: "generation", value: "gen_old" }],
  });
  fixture.session.binding.flush();
  const bytes = Buffer.from("immutable unused media"),
    hash = computeImageHash(bytes);
  const mediaFile = mediaRelativePath(hash, "png");
  await mkdir(join(fixture.projectDir, "media", hash.slice(0, 2)), {
    recursive: true,
  });
  await writeFile(join(fixture.projectDir, mediaFile), bytes);
  await fixture.call("media.register", {
    hash,
    ext: "png",
    mime: "image/png",
    bytes: bytes.length,
    width: 10,
    height: 10,
    source: "generated",
  });
  fixture.session.project.generations.set(
    "gen_old",
    new Y.Map(
      Object.entries({
        id: "gen_old",
        state: "done",
        prompt: "Exact prompt",
        actor: "agent:old",
        outputs: [hash],
        costUsd: "0.27",
      }),
    ),
  );
  const before = Y.encodeStateAsUpdate(fixture.session.project.doc);
  const history = fixture.session.personHistory.state("client-a");
  const args = await stage(fixture);
  const result = (await fixture.call("project.duplicate", args)) as {
    projectId: string;
    slug: string;
  };
  expect(result).toEqual({
    projectId: expect.stringMatching(/^cp_/),
    slug: args.slug,
  });
  expect(result.projectId).not.toBe(fixture.projectId);
  const read = await readProject(args.projectDir);
  try {
    await readGenerations(args.wiringDir, read.project);
    expect(read.project.meta.get("title")).toBe("Duplicate");
    expect(read.project.meta.get("id")).toBe(result.projectId);
    expect(read.project.pages.toArray()).toEqual(
      fixture.session.project.pages.toArray(),
    );
    expect(read.project.nodes.get(node.id)?.get("pluginData")).toEqual(
      node.pluginData,
    );
    expect(read.project.generations.toJSON()).toEqual(
      fixture.session.project.generations.toJSON(),
    );
    expect(read.project.media.toJSON()).toEqual(
      fixture.session.project.media.toJSON(),
    );
    expect(await readFile(join(args.projectDir, mediaFile))).toEqual(bytes);
    expect(await readFile(join(args.projectDir, "preview.png"), "utf8")).toBe(
      "derived preview",
    );
    expect(await readdir(args.projectDir)).not.toContain("cache");
    expect(await readdir(args.projectDir)).not.toContain("generations.jsonl");
    expect(Y.encodeStateAsUpdate(fixture.session.project.doc)).toEqual(before);
    expect(fixture.session.personHistory.state("client-a")).toEqual(history);
    expect(
      await readFile(join(fixture.projectDir, "canvas.json"), "utf8"),
    ).toBe(originalDisk);
  } finally {
    read.project.doc.destroy();
  }
});

it("refuses conflicts, running work and absent media before publishing a manifest", async () => {
  const fixture = await hostFixture();
  fixture.session.autosave.paused = true;
  const args = await stage(fixture);
  fixture.session.conflicts = ["canvas.json"];
  await expect(fixture.call("project.duplicate", args)).rejects.toMatchObject({
    code: "conflict",
  });
  fixture.session.conflicts = [];
  fixture.session.project.generations.set(
    "pending",
    new Y.Map(Object.entries({ id: "pending", state: "pending" })),
  );
  await expect(fixture.call("project.duplicate", args)).rejects.toMatchObject({
    code: "busy",
  });
  fixture.session.project.generations.clear();
  await fixture.call("run.begin", {
    runId: "run-active",
    actor: "agent:run-active",
  });
  await expect(fixture.call("project.duplicate", args)).rejects.toMatchObject({
    code: "busy",
  });
  await fixture.call("run.end", { runId: "run-active", outcome: "stopped" });
  fixture.session.project.media.set(
    "0".repeat(40),
    new Y.Map(Object.entries({ hash: "0".repeat(40), ext: "png", bytes: 10 })),
  );
  await expect(fixture.call("project.duplicate", args)).rejects.toMatchObject({
    code: expect.any(String),
  });
  expect(await readdir(args.projectDir)).not.toContain("canvas.json");
});

it.each(["removed", "replaced"])(
  "fences a %s stage lease between canonical writes without deleting the live stage",
  async (mode) => {
    const fixture = await hostFixture();
    fixture.session.autosave.paused = true;
    const args = await stage(fixture);
    const marker = join(args.projectDir, ".studio-duplicate-lease");
    const real = files.atomicWrite;
    let written = false;
    vi.spyOn(files, "atomicWrite").mockImplementation(async (...input) => {
      const result = await real(...input);
      if (input[0] === args.projectDir && !written) {
        written = true;
        if (mode === "removed") await unlink(marker);
        else {
          await rename(marker, `${marker}.old`);
          await writeFile(marker, args.stageLease.token);
        }
      }
      return result;
    });
    const outcome = await fixture.call("project.duplicate", args).then(
      () => ({ code: "published" }),
      (error) => error,
    );
    expect(outcome).toMatchObject({ code: "unavailable" });
    expect(written).toBe(true);
    expect(await readdir(args.projectDir)).not.toContain("canvas.json");
  },
);

it("refuses stale external bytes and a preexisting destination without changing either", async () => {
  const fixture = await hostFixture();
  fixture.session.autosave.paused = true;
  const args = await stage(fixture);
  await writeFile(
    join(args.projectDir, "canvas.json"),
    "existing destination",
  );
  await expect(fixture.call("project.duplicate", args)).rejects.toMatchObject({
    code: "conflict",
  });
  expect(await readFile(join(args.projectDir, "canvas.json"), "utf8")).toBe(
    "existing destination",
  );
  await unlink(join(args.projectDir, "canvas.json"));
  await writeFile(join(fixture.projectDir, "canvas.json"), "external change");
  await expect(fixture.call("project.duplicate", args)).rejects.toMatchObject({
    code: "conflict",
  });
  expect(await readdir(args.projectDir)).not.toContain("canvas.json");
});

it("reports cancellation when native revokes the lease before host admission", async () => {
  const fixture = await hostFixture();
  const args = await stage(fixture);
  await unlink(join(args.projectDir, ".studio-duplicate-lease"));
  await expect(fixture.call("project.duplicate", args)).rejects.toMatchObject({
    code: "unavailable",
  });
  expect(await readdir(args.projectDir)).toEqual([]);
});

it("keeps a durable duplicate successful when its derived preview cannot write", async () => {
  const fixture = await hostFixture();
  const args = await stage(fixture);
  vi.spyOn(preview, "writePreview").mockRejectedValue(
    new Error("Preview disk failure"),
  );
  const result = (await fixture.call("project.duplicate", args)) as {
    projectId: string;
  };
  const loaded = await readProject(args.projectDir);
  try {
    expect(loaded.project.meta.get("id")).toBe(result.projectId);
  } finally {
    loaded.project.doc.destroy();
  }
});
