import { dirname, join } from "node:path";
import { expect, test } from "vitest";
import { createNativeHostFixture } from "./support/native-host-port.js";
import { prepareProjects } from "./support/restore-projects.js";

test("the real host opens a fixture with separate content and private wiring directories", async () => {
  const fx = await createNativeHostFixture();
  const root = dirname(dirname(fx.projectDir));
  expect(fx.projectDir).toBe(join(root, "canvases", "canvas"));
  expect(fx.wiringDir).toBe(join(root, ".exec", "design", "canvas"));
  expect((await fx.open("reopened")).projectId).toBe(fx.projectId);
});

test("restored projects open independently and retain their edits across a real host restart", async () => {
  const fx = await createNativeHostFixture();
  const projects = await prepareProjects(fx, ["a", "b"]);
  const open = (key: string) => projects.open({ slug: projects.slug(key), client_id: `restore-${key}` });
  expect((await open("a")).projectId).toBe(projects.id("a"));
  expect((await open("b")).projectId).toBe(projects.id("b"));
  await fx.dispatch("project.edit", {
    projectId: projects.id("b"), clientId: "restore-b", edit: { kind: "title", title: "Restored Canvas" },
  });
  await fx.restart();
  expect((await open("a")).title).toBe("Canvas");
  expect((await open("b")).title).toBe("Restored Canvas");
});
