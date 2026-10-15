import { expect, test } from "vitest";
import * as Y from "yjs";
import { UndoHistory, transact } from "../src";
import { replica } from "./helpers";

test("omitted options retain unscoped and client-specific generic history", () => {
  const fixture = replica();
  const history = new UndoHistory(fixture.project);
  try {
    const person = history.forActor("person:test", { clientId: "client-a" });
    transact(fixture.project, { actor: "person:test", clientId: "client-a", label: "Person edit" }, () => {
      fixture.project.settings.set("person", true);
    });
    transact(fixture.project, { actor: "agent:unscoped", label: "Generic agent edit" }, () => {
      fixture.project.settings.set("unscoped", true);
    });
    const unscoped = history.forActor("agent:unscoped");
    expect(unscoped.canUndo()).toBe(true);
    expect(person.canUndo()).toBe(true);
    unscoped.undo();
    expect(fixture.project.settings.has("unscoped")).toBe(false);
    expect(fixture.project.settings.get("person")).toBe(true);
    person.undo();
    expect(fixture.project.settings.has("person")).toBe(false);
    transact(fixture.project, { actor: "agent:run", runId: "run", label: "Run edit" }, () => {
      fixture.project.generations.set("run", new Y.Map([["state", "pending"]]));
    });
    expect(history.undoRun("run")).toBe(1);
    expect(fixture.project.generations.has("run")).toBe(false);
  } finally { history.destroy(); }
});

test("releasing an empty client id refuses before touching another manager", () => {
  const fixture = replica();
  const history = new UndoHistory(fixture.project);
  try {
    const manager = history.forActor("person:test", { clientId: "client-a" });
    expect(() => history.releaseClient("person:test", "")).toThrow();
    expect(history.forActor("person:test", { clientId: "client-a" })).toBe(manager);
  } finally { history.destroy(); }
});
