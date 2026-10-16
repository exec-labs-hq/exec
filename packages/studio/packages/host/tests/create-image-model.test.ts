import { mkdir } from "node:fs/promises";
import { expect, it } from "vitest";
import { hostFixture } from "./fixtures";

type Fx = Awaited<ReturnType<typeof hostFixture>>;
// New optional field: nothing earlier to be RED against.
async function savedModel(fx: Fx, name: string, extra: Record<string, unknown>) {
  const projectDir = `${fx.root}/canvases/${name}`;
  await mkdir(projectDir, { recursive: true });
  const created = (await fx.runtime.dispatch("project.create", { projectDir, title: name, ...extra })) as { projectId: string };
  await fx.runtime.dispatch("project.open", {
    projectDir, wiringDir: `${fx.root}/.exec/design/${name}`, blobDir: `${fx.root}/blobs`,
    clientId: `c-${name}`, actor: "person:test",
  });
  return (await fx.runtime.dispatch("generation.settings", { projectId: created.projectId }) as { model?: string }).model;
}

it("project.create seeds the saved image model when one is given", async () => {
  expect(await savedModel(await hostFixture(), "seeded", { imageModel: "openrouter:acme/draw" })).toBe("openrouter:acme/draw");
});

it("project.create keeps the built-in default when none is given", async () => {
  expect(await savedModel(await hostFixture(), "plain", {})).toBe("openrouter:google/gemini-3-pro-image");
});

it("project.create refuses an empty or oversized model", async () => {
  const fx = await hostFixture();
  for (const imageModel of ["", "x".repeat(257)]) {
    await expect(fx.runtime.dispatch("project.create", { projectDir: `${fx.root}/canvases/bad`, title: "bad", imageModel }))
      .rejects.toMatchObject({ code: "invalid_arguments" });
  }
});
