import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { buildTemplateOps, getTemplate, listTemplates } from "exec-video/templates";
import { expect, it } from "vitest";
import { hostFixture } from "./fixtures";

type Edit = { applied: number; created: string[]; durationF: number };
type Timeline = {
  settings: { width: number; height: number };
  tracks: { id: string; kind: string; order: number }[];
  clips: { id: string; track: string; start: number; dur: number; blockId: string | null; source: { hash: string } }[];
};

it.each(listTemplates().map((t) => t.id))("host applies the %s template as one batch with real motion sources", async (id) => {
  const fx = await hostFixture();
  const template = getTemplate(id)!;
  const ops = buildTemplateOps(template);
  const result = (await fx.call("timeline.edit", { clientId: "client-a", actor: "person:test", ops })) as Edit;
  expect(result.applied).toBe(ops.length);
  expect(result.durationF).toBe(Math.round((template.durationMs / 1000) * 30));

  const timeline = (await fx.call("timeline.read", { include: ["settings", "tracks", "clips"] })) as Timeline;
  const tracks = ["t_backdrop", "t_main", "t_accent", ...(template.music ? ["a_music"] : [])];
  expect(timeline.tracks.map((t) => t.id)).toEqual(tracks);
  expect(timeline.clips).toHaveLength(template.scenes.length);
  for (const clip of timeline.clips) {
    expect(clip.blockId).not.toBeNull();
    expect(clip.source.hash).toMatch(/^[0-9a-f]{40}$/);
  }
});

it("host refuses a template on a cut that already has its tracks with a structured error, and changes nothing", async () => {
  const fx = await hostFixture();
  const ops = buildTemplateOps(getTemplate("launch-film")!);
  await fx.call("timeline.edit", { clientId: "client-a", actor: "person:test", ops });
  const again = await fx.call("timeline.edit", { clientId: "client-a", actor: "person:test", ops });
  expect(again).toMatchObject({ error: { code: "invalid_op", op_index: 0 } });
  const timeline = (await fx.call("timeline.read", { include: ["clips"] })) as Timeline;
  expect(timeline.clips).toHaveLength(getTemplate("launch-film")!.scenes.length);
});


it("a recipe with an empty-timeline guard cannot overwrite existing work", async () => {
  const fx = await hostFixture();
  const edit = (ops: readonly unknown[]) => fx.call("timeline.edit", { clientId: "client-a", actor: "person:test", ops });
  const read = () => fx.call("timeline.read", { include: ["settings", "tracks", "clips"] });
  await edit([{ op: "track_add", id: "user_audio", kind: "music", name: "My track" }]);
  const before = await read();
  const result = await edit(buildTemplateOps(getTemplate("vertical-teaser")!));
  expect(result).toMatchObject({ error: { code: "invalid_op", op_index: 0 } });
  expect(await read()).toEqual(before);
});

it("rejects the retired project seeding field before publishing a project", async () => {
  const fx = await hostFixture();
  const projectDir = join(fx.root, "drafts", "former-template-project");
  await mkdir(projectDir, { recursive: true });
  await expect(fx.runtime.dispatch("project.create", {
    projectDir, title: "Former template project", templateId: "vertical-teaser",
  })).rejects.toMatchObject({ code: "invalid_arguments" });
  await expect(readFile(join(projectDir, "canvas.json"))).rejects.toMatchObject({ code: "ENOENT" });
});
