import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createEditor } from "@exec-studio/core/editor/create";
import { readProject, writeProject } from "@exec-studio/project";
import {
  bindProjectGraph,
  createProjectGraph,
  createOrigin,
} from "@exec-studio/sync";
import { hostFixture } from "./fixtures";

it("saves edits on clean pages while retaining an indexed merge-conflicted page", async () => {
  let markedFile = "";
  const fixture = await hostFixture(async (dir) => {
    const loaded = await readProject(dir);
    const editor = createEditor({
      graph: createProjectGraph(loaded.project),
      skipInitialGraphSetup: true,
    });
    editor.subscribeToGraph();
    const binding = bindProjectGraph(loaded.project, editor, () =>
      createOrigin({ actor: "system:fixture", label: "Fixture" }),
    );
    try {
      editor.graph.addPage("Clean");
      binding.flush();
      await writeProject(dir, loaded.project);
      const manifest = JSON.parse(
        await readFile(join(dir, "canvas.json"), "utf8"),
      );
      markedFile = manifest.pages[0].file;
      await writeFile(
        join(dir, markedFile),
        "<<<<<<< ours\n{}\n=======\n{}\n>>>>>>> theirs\n",
      );
    } finally {
      binding.destroy();
      editor.dispose();
      loaded.project.doc.destroy();
    }
  });
  const id = fixture.session.project.pages.get(1);
  await fixture.call("project.edit", {
    clientId: "client-a",
    edit: { kind: "page_rename", id, name: "Saved clean page" },
  });
  await fixture.session.autosave.flush();
  const manifest = JSON.parse(
    await readFile(join(fixture.projectDir, "canvas.json"), "utf8"),
  );
  expect(
    manifest.pages.find((page: { id: string }) => page.id === id).name,
  ).toBe("Saved clean page");
  expect(
    await readFile(join(fixture.projectDir, markedFile), "utf8"),
  ).toContain("<<<<<<< ours");
});
