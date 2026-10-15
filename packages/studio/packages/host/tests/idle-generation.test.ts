import { expect, it } from "vitest";
import * as Y from "yjs";
import { hostFixture } from "./fixtures";

it("retains an idle project while an asynchronous generation is active", async () => {
  const fixture = await hostFixture();
  fixture.session.autosave.paused = true;
  fixture.session.clients.clear();
  fixture.session.project.generations.set(
    "gen_active",
    new Y.Map([["state", "pending"]]),
  );
  fixture.session.autosave.dirty = false;
  await fixture.runtime.projects.unloadIdle(
    fixture.session.lastAccess + 11 * 60 * 1000,
  );
  expect(fixture.runtime.projects.sessions.has(fixture.projectId)).toBe(true);
  expect(fixture.session.project.doc.isDestroyed).toBe(false);
});
