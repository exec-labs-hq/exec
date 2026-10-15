// An invalid canvas call says why, as a closed reason plus a short field path, never raw text.
import { expect, it } from "vitest";
import { HostError } from "../src/errors";
import { executeDiscovery, executeTool } from "../src/tool-execution";
import { hostFixture } from "./fixtures";

const ACTOR = "agent:mcp:test";
async function reasonOf(run: () => Promise<unknown>) {
  const error = await run().then(() => undefined, (caught: unknown) => caught);
  expect(error).toBeInstanceOf(HostError);
  return (error as HostError).details;
}

it("names the missing argument", async () => {
  const fx = await hostFixture();
  expect(await reasonOf(() => executeTool(fx.session, "describe_canvas_nodes", {}, ACTOR))).toEqual({
    reason: "missing_field",
    field: "ids",
  });
});

it("names an unknown argument, reduced to identifier characters", async () => {
  const fx = await hostFixture();
  const details = await reasonOf(() =>
    executeTool(fx.session, "describe_canvas_nodes", { ids: ["a"], "bad key!": 1 }, ACTOR),
  );
  expect(details).toEqual({ reason: "unknown_field", field: "bad_key_" });
});

it("names a bad value by its path", async () => {
  const fx = await hostFixture();
  const details = await reasonOf(() =>
    executeTool(fx.session, "describe_canvas_nodes", { ids: [1] }, ACTOR),
  );
  expect(details).toEqual({ reason: "bad_value", field: "ids.0" });
});

it("classifies a missing node", async () => {
  const fx = await hostFixture();
  expect(
    await reasonOf(() => executeTool(fx.session, "structure_canvas_nodes", { action: "delete", ids: ["9:999"] }, ACTOR)),
  ).toEqual({ reason: "unknown_node" });
});

it("classifies render failures without leaking their text", async () => {
  const fx = await hostFixture();
  const render = (jsx: string) => () => executeTool(fx.session, "render", { jsx }, ACTOR);
  expect(await reasonOf(render("<Frame><Text>hi</Frame>"))).toEqual({ reason: "jsx_syntax" });
  expect(await reasonOf(render('<Icon name="Shopping bag" />'))).toEqual({ reason: "unknown_icon" });
  expect(await reasonOf(render("<Nope />"))).toEqual({ reason: "unknown_name", field: "Nope" });
});

it("tells an unlisted schema lookup to list the tools", async () => {
  expect(await reasonOf(() => executeDiscovery("tool_schema", { name: "canvas_open" }))).toEqual({
    reason: "unknown_tool",
  });
});
