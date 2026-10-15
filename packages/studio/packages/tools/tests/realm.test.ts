import { describe, expect, it } from "vitest";
import { SceneGraph } from "@exec-studio/scene-graph";
import { renderSandbox } from "../src/jsx-sandbox";
describe("realm-owned design JSX", () => {
  it("preserves runtime instance override Maps and undefined values in unrelated nodes", async () => {
    const graph = new SceneGraph();
    const page = graph.getPages()[0];
    const node = graph.createNode("RECTANGLE", page.id);
    node.instanceOverrides.self.set("text", "Override");
    node.instanceOverrides.descendants.set(
      "child",
      new Map([["opacity", undefined]]),
    );
    const result = await renderSandbox(graph, page.id, {
      jsx: '<Frame name="New" width={200} height={100} />',
    });
    const copy = result.nodes.find((entry) => entry.id === node.id)!;
    expect(copy.instanceOverrides.self.get("text")).toBe("Override");
    expect(
      copy.instanceOverrides.descendants.get("child")?.has("opacity"),
    ).toBe(true);
    expect(
      copy.instanceOverrides.descendants.get("child")?.get("opacity"),
    ).toBeUndefined();
  });
  it("has no Node bindings or host callback constructors", async () => {
    const graph = new SceneGraph();
    const result = await renderSandbox(graph, graph.getPages()[0].id, {
      jsx: `<Frame name={Object.constructor('return [typeof process, typeof require, typeof fetch, typeof Buffer, typeof WebAssembly, typeof setTimeout].join(":")')()} />`,
    });
    expect((result.result as { name: string }).name).toBe(
      Array(6).fill("undefined").join(":"),
    );
  });
  it("bounds typed-array allocations inside the renderer", async () => {
    const graph = new SceneGraph();
    const small = await renderSandbox(graph, graph.getPages()[0].id, {
      jsx: '<Frame name={String(new Uint8Array(1024 * 1024).length)} />',
    });
    expect((small.result as { name: string }).name).toBe("1048576");
    await expect(
      renderSandbox(graph, graph.getPages()[0].id, {
        jsx: '<Frame name={String(new Uint8Array(300 * 1024 * 1024).length)} />',
      }),
    ).rejects.toThrow("Canvas JSX could not render");
  });
  it("preserves dynamic maps, local helpers, loops, and design helpers", async () => {
    const graph = new SceneGraph();
    const result = await renderSandbox(graph, graph.getPages()[0].id, {
      jsx: `(() => {
        const labels = [];
        for (let i = 0; i < 3; i++) labels.push('Item ' + i);
        const card = (label) => <Frame name={label} fill={solid('#112233')} />;
        return <Frame name="Dynamic">{labels.map(card)}</Frame>;
      })()`,
    });
    const frame = result.nodes.find((node) => node.name === "Dynamic")!;
    expect(
      frame.childIds.map((id) => result.nodes.find((node) => node.id === id)?.name),
    ).toEqual(["Item 0", "Item 1", "Item 2"]);
  });
  it("drains async icon jobs inside the interpreter", async () => {
    const graph = new SceneGraph();
    const result = await renderSandbox(graph, graph.getPages()[0].id, {
      jsx: '<Frame name="Async"><Icon name="lucide:star" size={24} /></Frame>',
    });
    const frame = result.nodes.find((node) => node.name === "Async")!;
    expect(frame.childIds).toHaveLength(1);
    expect(
      result.nodes.find((node) => node.id === frame.childIds[0])?.childIds.length,
    ).toBeGreaterThan(0);
  });
  it("renders a large dynamic canvas with unique node identities", async () => {
    const graph = new SceneGraph();
    const result = await renderSandbox(graph, graph.getPages()[0].id, {
      jsx: `<Frame name="Large">{Array.from({length: 2000}, (_, i) =>
        <Rectangle name={'Item ' + i} width={20} height={20} />
      )}</Frame>`,
    });
    const frame = result.nodes.find((node) => node.name === "Large")!;
    expect(frame.childIds).toHaveLength(2000);
    expect(new Set(result.nodes.map((node) => node.id)).size).toBe(result.nodes.length);
    expect(result.nodes.find((node) => node.id === frame.childIds[1999])?.name).toBe("Item 1999");
  });
  it("bounds recursive helpers and permits the next render", async () => {
    const graph = new SceneGraph();
    await expect(
      renderSandbox(graph, graph.getPages()[0].id, {
        jsx: `(() => {
          const recurse = (n) => n ? recurse(n - 1) : 'Done';
          return <Frame name={recurse(1000000)} />;
        })()`,
      }),
    ).rejects.toThrow("Canvas JSX could not render");
    const next = await renderSandbox(graph, graph.getPages()[0].id, {
      jsx: '<Frame name="Recovered" />',
    });
    expect((next.result as { name: string }).name).toBe("Recovered");
  });
  it("retains a near-budget allocation across Promise jobs while rendering", async () => {
    const graph = new SceneGraph();
    const result = await renderSandbox(graph, graph.getPages()[0].id, {
      jsx: `(() => {
        const bytes = new Uint8Array(220 * 1024 * 1024);
        globalThis.nearBudget = (async () => {
          await Promise.resolve();
          return bytes;
        })();
        return <Frame name={String(bytes.byteLength)} />;
      })()`,
    });
    expect((result.result as { name: string }).name).toBe("230686720");
    expect(result.roots).toHaveLength(1);
  });
  it("bounds self-rescheduling Promise jobs", async () => {
    const graph = new SceneGraph();
    const started = Date.now();
    await expect(
      renderSandbox(graph, graph.getPages()[0].id, {
        jsx: `(() => {
        const loop = () => Promise.resolve().then(loop);
        loop();
        return <Frame name="Runaway" />;
      })()`,
      }),
    ).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(7500);
  });
  it("terminates CPU loops within the worker deadline", async () => {
    const graph = new SceneGraph();
    const started = Date.now();
    await expect(
      renderSandbox(graph, graph.getPages()[0].id, {
        jsx: "(() => {while(true) {}})()",
      }),
    ).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(7500);
  });
});
