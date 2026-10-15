import { describe, expect, it, vi } from "vitest";
import { createOrigin, transact } from "@exec-studio/sync";
import { hostFixture } from "./fixtures";
describe("run ownership", () => {
  it("does not count concurrent person changes in an agent summary", async () => {
    const fixture = await hostFixture();
    await fixture.call("run.begin", { runId: "run_a", actor: "agent:run_a" });
    fixture.session.binding.transact(
      createOrigin({
        actor: "person:test",
        clientId: "client-a",
        label: "Person creates",
      }),
      () => {
        fixture.session.editor.graph.createNode(
          "RECTANGLE",
          fixture.session.project.pages.get(0),
          { name: "Person" },
        );
      },
    );
    const result = await fixture.call("run.end", {
      runId: "run_a",
      outcome: "completed",
    });
    expect(result).toEqual({
      summary: { created: 0, updated: 0, deleted: 0, images: [] },
    });
  });
  it("keeps the run page reserved after the original thirty-second lease expires", async () => {
    const now = Date.now();
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const fixture = await hostFixture();
      await fixture.call("run.begin", { runId: "run_a", actor: "agent:run_a" });
      vi.setSystemTime(now + 31000);
      await expect(
        fixture.call("tool.call", {
          tool: "create_page",
          args: { name: "Foreign" },
          actor: "agent:mcp:other",
        }),
      ).rejects.toMatchObject({ code: "busy" });
    } finally {
      vi.useRealTimers();
    }
  });
});
