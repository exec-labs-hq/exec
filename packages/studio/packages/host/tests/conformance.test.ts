import {
  mkdtemp,
  mkdir,
  readdir,
  readFile,
  rm,
  writeFile,
  realpath,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import * as Y from "yjs";
import { expect, it } from "vitest";
import { projectDocFrom } from "@exec-studio/sync";
import { bundleHost, startChild } from "./child";

/** Every shared history record in a wiring folder, one file per finished request. */
async function history(wiringDir: string) {
  const folder = join(wiringDir, "generations");
  const files = await readdir(folder);
  return (await Promise.all(files.map((file) => readFile(join(folder, file), "utf8")))).join("\n");
}

it("runs the production bundle through protocol, JSX, local fonts, WASM, generation and durable shutdown", async () => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "exec-studio-bundle-")),
  );
  const projectDir = join(root, "project"),
    wiringDir = join(root, "wiring"),
    blobDir = join(root, "blobs"),
    runtimeDir = join(root, "runtime");
  let child: ReturnType<typeof startChild> | undefined;
  try {
    await bundleHost(runtimeDir);
    await Promise.all([projectDir, wiringDir, blobDir].map((dir) => mkdir(dir)));
    child = startChild(blobDir, runtimeDir);
    expect(await child.ready).toMatchObject({
      t: "ready",
      v: 1,
      engine: "1d15d455f2f5d30f8ede05ed6a041c9502ec3e9c",
    });
    for (let index = 0; index < 50; index++) {
      expect(await child.message({ t: "ping" })).toMatchObject({ t: "pong" });
      const response = await child.message({
        t: "req",
        op: "project.create",
        args: { projectDir, title: "", unknown: index },
      });
      expect(response).toMatchObject({
        ok: false,
        error: { code: "invalid_arguments" },
      });
    }
    const created = await child.request("project.create", {
      projectDir,
      title: "Fixture",
    });
    const projectId = created.projectId;
    const admittedChild = child;
    const call = (op: string, args: Record<string, unknown> = {}) =>
      admittedChild.request(op, { projectId, ...args });
    const opened = await child.request("project.open", {
      projectDir,
      wiringDir,
      blobDir,
      clientId: "client-a",
      actor: "person:test",
    });
    expect(opened.history).toMatchObject({ canUndo: false, canRedo: false });
    expect(opened.conflict).toEqual({
      externalChangedFiles: [],
      mergeConflicts: [],
    });
    const copy = projectDocFrom(new Y.Doc());
    Y.applyUpdate(copy.doc, Buffer.from(opened.update as string, "base64"));
    const pageId = copy.pages.get(0);
    copy.nodes.get(pageId)!.set("name", "Edited page");
    await call("sync.push", {
      clientId: "client-a",
      update: Buffer.from(Y.encodeStateAsUpdate(copy.doc)).toString("base64"),
      origin: { actor: "person:test", label: "Rename page" },
    });
    copy.doc.destroy();
    const rendered = await call("tool.call", {
      tool: "render",
      actor: "agent:mcp:test",
      args: {
        jsx: '<Frame name="Card" width={240} height={120} background="#fafafa" layout="VERTICAL" gap={8}><Text fontFamily="Inter" fontSize={18} color="#111111">Exec fixture</Text><Icon name="lucide:star" size={24} /></Frame>',
      },
    });
    expect(rendered.id).toEqual(expect.any(String));
    const isolated = await call("tool.call", {
      tool: "render",
      actor: "agent:mcp:test",
      args: {
        jsx: `<Frame name={Object.constructor('return typeof process + ":" + typeof require + ":" + typeof fetch')()} />`,
      },
    });
    expect(isolated.name).toBe("undefined:undefined:undefined");
    const pageTree = () =>
      call("tool.call", {
        tool: "get_page_tree",
        actor: "agent:mcp:test",
        args: {},
      });
    const beforeDeniedRender = await pageTree();
    await expect(
      call("tool.call", {
        tool: "render",
        actor: "agent:mcp:test",
        args: {
          jsx: '<Frame name={String(new Uint8Array(300 * 1024 * 1024).length)} />',
        },
      }),
    ).rejects.toThrow();
    expect(await pageTree()).toEqual(beforeDeniedRender);
    for (const format of ["jsx", "tailwind"]) {
      const code = await call("export.code", { nodeId: rendered.id, format });
      expect(code.code).toEqual(expect.stringContaining("Exec fixture"));
      if (format === "tailwind")
        expect(code.code).toEqual(expect.stringContaining("<svg"));
    }
    const exported = await call("tool.call", {
      tool: "export_image",
      actor: "agent:mcp:test",
      args: { ids: [rendered.id], format: "PNG", scale: 1 },
    });
    const png = Buffer.from(exported.base64 as string, "base64");
    expect([...png.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    expect(png.length).toBeGreaterThan(100);
    const hash = createHash("sha1").update(png).digest("hex");
    await mkdir(join(projectDir, "media", hash.slice(0, 2)), {
      recursive: true,
    });
    await writeFile(
      join(projectDir, "media", hash.slice(0, 2), `${hash}.png`),
      png,
    );
    await call("media.register", {
      hash,
      ext: "png",
      mime: "image/png",
      bytes: png.length,
      width: 240,
      height: 120,
      source: "generated",
    });
    const generated = await call("generation.begin", {
      generationId: "gen_fixture",
      actor: "person:test",
      clientId: "client-a",
      request: { prompt: "A fixture", count: 1 },
    });
    expect(generated.placeholders).toHaveLength(1);
    await call("generation.complete", {
      generationId: "gen_fixture",
      outputs: [{ hash, ext: "png", width: 240, height: 120 }],
      costUsd: "0.02",
    });
    expect(
      await call("media.replace", {
        clientId: "client-a",
        actor: "person:test",
        nodeId: (generated.placeholders as string[])[0],
        fillIndex: 0,
        expectedHash: hash,
        hash,
      }),
    ).toEqual({ nodeIds: generated.placeholders });
    const duplicateDir = join(root, "duplicate-stage");
    const duplicateWiringDir = join(root, "duplicate-wiring");
    const stageToken = randomUUID();
    await mkdir(duplicateDir);
    await writeFile(join(duplicateDir, ".studio-duplicate-lease"), stageToken, {
      flag: "wx",
    });
    const duplicate = await call("project.duplicate", {
      clientId: "client-a",
      projectDir: duplicateDir,
      wiringDir: duplicateWiringDir,
      slug: "fixture-copy",
      title: "Fixture copy",
      stageLease: { token: stageToken },
    });
    expect(duplicate).toEqual({
      projectId: expect.any(String),
      slug: "fixture-copy",
    });
    expect(duplicate.projectId).not.toBe(projectId);
    expect(
      await readFile(
        join(duplicateDir, "media", hash.slice(0, 2), `${hash}.png`),
      ),
    ).toEqual(png);
    expect(await history(duplicateWiringDir)).toContain('"costUsd":"0.02"');
    expect(await readdir(duplicateDir)).not.toContain("generations");
    expect(
      [...(await readFile(join(duplicateDir, "preview.png")))].slice(0, 8),
    ).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    expect(await call("media.missing")).toEqual({ hashes: [] });
    expect(await child.shutdown()).toBe(0);
    const manifest = JSON.parse(
      await readFile(join(projectDir, "canvas.json"), "utf8"),
    );
    expect(manifest.pages[0].name).toBe("Edited page");
    expect(await history(wiringDir)).toContain('"state":"done"');
    const reopened = startChild(blobDir, runtimeDir);
    try {
      await reopened.ready;
      const next = await reopened.request("project.open", {
        projectDir,
        wiringDir,
        blobDir,
        clientId: "client-b",
        actor: "person:test",
      });
      expect(next.projectId).toBe(projectId);
      expect(await reopened.shutdown()).toBe(0);
    } finally {
      reopened.kill();
    }
  } finally {
    child?.kill();
    await rm(root, { recursive: true, force: true });
  }
}, 30000);
